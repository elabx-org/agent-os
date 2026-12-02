/**
 * The plain summary of a run step: what happened, in a few true sentences,
 * before any log. For a command it reads the end of its output for a small
 * set of well-known shapes (a test runner's counts and failed tests, a
 * compiler's first errors, a missing command or file, a killed process)
 * and says only what it can show, quoting the lines it relied on. It never
 * says a command passed from words in its output (only its exit code says
 * that), never guesses a cause and never suggests a fix. No model call.
 * Client-safe and pure.
 */

import { tookText } from "../jobs/types";
import { limitText } from "../commands/types";
import { skippedLine } from "../commands/screen-text";
import type { JobCode, JobState } from "../jobs/types";

/** How much of the end of the output is read */
export const SUMMARY_LINES = 400;
export const SUMMARY_BYTES = 64 * 1024;
const QUOTE_MAX = 300;
const FINDINGS_MAX = 5;
const LAST_LINES = 10;
/** Only this much of a line is matched: a 64 KiB line is read no further */
const MATCH_MAX = 4000;

export type SummaryShape =
  | "tests"
  | "compile"
  | "not_found"
  | "no_file"
  | "killed"
  | "timeout";

export interface SummaryQuote {
  /** The line as text, at most 300 characters (a longer one ends "…") */
  text: string;
  /** Its place counted from the last line of the output (0: the last) */
  fromEnd: number;
}

export interface SummaryFinding {
  text: string;
  quotes: SummaryQuote[];
}

export interface RunSummary {
  /** From stored facts only */
  headline: string;
  findings: SummaryFinding[];
  shape: SummaryShape | null;
  /** What happens next, where there is something true to say */
  next: string | null;
  /** The last lines when nothing was recognised */
  last: SummaryQuote[];
}

export interface CommandSummaryInput {
  /** The last lines of its output as plain text (ANSI already stripped) */
  lines: string[];
  state: JobState;
  endReason: string | null;
  exitCode: number | null;
  error: string | null;
  startedAt: number | null;
  endedAt: number | null;
  limitMs: number;
  machineName: string;
  logGone: boolean;
  logSize: number;
  /** Files it kept, when any */
  keptCount?: number;
  /** The signal that ended it ("SIGKILL"), when its end reason is signal */
  signal?: string | null;
}

const clipQuote = (text: string) =>
  text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX - 1)}…` : text;

const took = (ms: number) => (ms < 1000 ? "less than a second" : tookText(ms));

const isOver = (s: JobState) =>
  s === "done" || s === "failed" || s === "stopped";

interface Line {
  text: string;
  /** For matching: clipped */
  m: string;
  fromEnd: number;
}

const quote = (l: Line): SummaryQuote => ({
  text: clipQuote(l.text),
  fromEnd: l.fromEnd,
});

const base = (path: string) => path.split("/").pop() || path;

function headlineOf(i: CommandSummaryInput): string {
  const ran =
    i.startedAt !== null && i.endedAt !== null
      ? took(Math.max(0, i.endedAt - i.startedAt))
      : null;
  const after = ran ? ` after ${ran}` : "";
  const m = i.machineName;
  if (i.state === "stopped") {
    if (i.endReason === "switch_off")
      return `It was cancelled when commands were turned off for ${m}.`;
    if (i.endReason === "runs_off")
      return "It was cancelled when Runs was turned off in Labs.";
    return i.startedAt
      ? `You cancelled it${after}.`
      : "You cancelled it before it started.";
  }
  if (i.state === "done") return `Passed in ${ran ?? "an unknown time"}.`;
  switch (i.endReason) {
    case "exit":
      return `It ended with code ${i.exitCode ?? "unknown"}${after}.`;
    case "timeout":
      return `It was stopped at its ${limitText(i.limitMs)} limit${after}.`;
    case "signal":
      return `Something outside AgentOS stopped it${after}.`;
    case "lost":
      return `AgentOS lost track of it. ${m} may have restarted.`;
    case "error":
      return i.error ? `It couldn't start: ${i.error}` : "It couldn't start.";
    default:
      return i.error ?? "It didn't run.";
  }
}

// ---- the shapes ----

const KILLED = /^(?:.{0,300}: )?Killed(?: ?: ?9)?$/;
const NOT_FOUND = [
  /(?:^|: )(?:line \d+: )?([^\s:]{1,200}): command not found$/,
  /command not found: ([^\s]{1,200})$/,
  /^(?:sh|dash): \d+: ([^\s:]{1,200}): not found$/,
];
const NO_FILE =
  /^(?:(.{1,200}?): )?(?:line \d+: )?(.{1,300}?): No such file or directory$/;
/** "cannot access 'build/App.app'" (ls, cp, stat): the path alone */
const CANNOT =
  /^(?:cannot|can't|could not|unable to) (?:access|stat|open|read|remove|find|create(?: regular file| directory)?)\s+(.{1,300})$/;
const QUOTED = /^(['"‘`])(.{1,300})['"’]$/;

/** The path a "No such file" line names, without the tool's own words */
function missingPath(raw: string): string {
  let p = raw.trim();
  const c = CANNOT.exec(p);
  if (c) p = c[1].trim();
  const q = QUOTED.exec(p);
  if (q) p = q[2];
  return p;
}

interface TestFailure {
  name: string;
  file: string | null;
  line: number | null;
  quotes: SummaryQuote[];
}

interface TestResult {
  failed: number | null;
  total: number | null;
  summary: Line;
  failures: TestFailure[];
}

const lastMatch = (lines: Line[], re: RegExp) => {
  for (let k = lines.length - 1; k >= 0; k--) {
    const m = re.exec(lines[k].m);
    if (m) return { line: lines[k], m };
  }
  return null;
};

const num = (s: string | undefined) => (s === undefined ? null : Number(s));

function dedupe(failures: TestFailure[]): TestFailure[] {
  const seen = new Set<string>();
  return failures.filter((f) => {
    if (seen.has(f.name)) return false;
    seen.add(f.name);
    return true;
  });
}

function xctest(lines: Line[]): TestResult | null {
  const hit = lastMatch(lines, /Executed (\d+) tests?, with (\d+) failures?/);
  if (!hit) return null;
  const failures: TestFailure[] = [];
  const re =
    /^(.{1,300}?\.swift):(\d+): error: (?:-\[([\w.]+) (\w+)\]|([\w.]+)\.(\w+)) : (.{0,300})$/;
  for (const l of lines) {
    const m = re.exec(l.m);
    if (!m) continue;
    const cls = (m[3] ?? m[5]).split(".").pop();
    failures.push({
      name: `${cls}.${m[4] ?? m[6]}`,
      file: base(m[1]),
      line: Number(m[2]),
      quotes: [quote(l)],
    });
  }
  return {
    failed: Number(hit.m[2]),
    total: Number(hit.m[1]),
    summary: hit.line,
    failures: dedupe(failures),
  };
}

function tap(lines: Line[]): TestResult | null {
  const tests = lastMatch(lines, /^# tests (\d+)$/);
  const fail = lastMatch(lines, /^# fail (\d+)$/);
  if (!tests || !fail) return null;
  const failures: TestFailure[] = [];
  for (let k = 0; k < lines.length; k++) {
    const m = /^\s*not ok \d+ - (.{1,200})$/.exec(lines[k].m);
    if (!m) continue;
    let file: string | null = null;
    let at: number | null = null;
    const quotes = [quote(lines[k])];
    for (let j = k + 1; j < Math.min(lines.length, k + 21); j++) {
      if (/^\s*(?:not )?ok \d+ - /.test(lines[j].m)) break;
      const loc = /location: '(.{1,300}?):(\d+):\d+'/.exec(lines[j].m);
      if (loc) {
        file = base(loc[1]);
        at = Number(loc[2]);
        quotes.push(quote(lines[j]));
        break;
      }
    }
    failures.push({ name: m[1].replace(/ # .*$/, ""), file, line: at, quotes });
  }
  // A parent's "not ok" repeats its failed children: the innermost are kept
  const leaves = failures.filter((f) => f.file !== null);
  return {
    failed: Number(fail.m[1]),
    total: Number(tests.m[1]),
    summary: fail.line,
    failures: dedupe(leaves.length ? leaves : failures),
  };
}

function jest(lines: Line[]): TestResult | null {
  const hit = lastMatch(
    lines,
    /^Tests:\s+(?:(\d+) failed, )?(?:\d+ skipped, )?(?:\d+ todo, )?(?:(\d+) passed, )?(\d+) total/
  );
  if (!hit) return null;
  const failures: TestFailure[] = [];
  for (let k = 0; k < lines.length; k++) {
    const m = /^\s*● (.{1,200})$/.exec(lines[k].m);
    if (!m || m[1].startsWith("Console")) continue;
    let file: string | null = null;
    let at: number | null = null;
    const quotes = [quote(lines[k])];
    for (let j = k + 1; j < Math.min(lines.length, k + 41); j++) {
      if (/^\s*● /.test(lines[j].m)) break;
      const loc = /\(([^()\s]{1,300}\.(?:[jt]sx?|mjs|cjs)):(\d+):\d+\)/.exec(
        lines[j].m
      );
      if (loc && !loc[1].includes("node_modules")) {
        file = base(loc[1]);
        at = Number(loc[2]);
        quotes.push(quote(lines[j]));
        break;
      }
    }
    failures.push({ name: m[1], file, line: at, quotes });
  }
  return {
    failed: num(hit.m[1]) ?? 0,
    total: Number(hit.m[3]),
    summary: hit.line,
    failures: dedupe(failures),
  };
}

function vitest(lines: Line[]): TestResult | null {
  const hit = lastMatch(
    lines,
    /^\s*Tests\s+(?:(\d+) failed \| )?(?:(\d+) passed)?.{0,200}\((\d+)\)/
  );
  if (!hit) return null;
  const failures: TestFailure[] = [];
  for (const l of lines) {
    const m = /^\s*(?:×|FAIL)\s+(.{1,200})$/.exec(l.m);
    if (!m) continue;
    const name = m[1].replace(/\s+\d+ms$/, "").trim();
    // "FAIL  src/a.test.ts > suite > name": the file is the first part
    const file = /^(\S+\.(?:[jt]sx?|mjs|cjs))(?: > |$)/.exec(name)?.[1] ?? null;
    failures.push({
      name,
      file: file ? base(file) : null,
      line: null,
      quotes: [quote(l)],
    });
  }
  return {
    failed: num(hit.m[1]) ?? 0,
    total: Number(hit.m[3]),
    summary: hit.line,
    failures: dedupe(failures),
  };
}

function pytest(lines: Line[]): TestResult | null {
  const hit = lastMatch(
    lines,
    /^=+ (.{0,300}\b(\d+) failed.{0,300}) in [\d.]+s(?: \([^)]{0,40}\))? =+$/
  );
  if (!hit) return null;
  const passed = /\b(\d+) passed/.exec(hit.m[1]);
  const failed = Number(hit.m[2]);
  const failures: TestFailure[] = [];
  for (const l of lines) {
    const m = /^FAILED (\S{1,300}?)::(\S{1,200})(?: - (.{0,200}))?$/.exec(l.m);
    if (!m) continue;
    const file = m[1];
    let at: number | null = null;
    const quotes = [quote(l)];
    const prefix = `${file}:`;
    for (const t of lines) {
      if (t.m.startsWith(prefix)) {
        const ln = /^[^:]+:(\d+): /.exec(t.m);
        if (ln) {
          at = Number(ln[1]);
          quotes.push(quote(t));
          break;
        }
      }
    }
    failures.push({ name: m[2], file: base(file), line: at, quotes });
  }
  return {
    failed,
    total: passed ? failed + Number(passed[1]) : null,
    summary: hit.line,
    failures: dedupe(failures),
  };
}

function goTest(lines: Line[]): TestResult | null {
  const fails: TestFailure[] = [];
  for (let k = 0; k < lines.length; k++) {
    const m = /^\s*--- FAIL: (\S{1,200}) \(([\d.]+)s\)$/.exec(lines[k].m);
    if (!m) continue;
    let file: string | null = null;
    let at: number | null = null;
    const quotes = [quote(lines[k])];
    for (let j = k + 1; j < Math.min(lines.length, k + 6); j++) {
      const loc = /^\s+(\S{1,300}_test\.go):(\d+):/.exec(lines[j].m);
      if (loc) {
        file = base(loc[1]);
        at = Number(loc[2]);
        quotes.push(quote(lines[j]));
        break;
      }
    }
    fails.push({ name: m[1], file, line: at, quotes });
  }
  const summary = lastMatch(lines, /^FAIL(?:\s|$)/);
  if (!fails.length || !summary) return null;
  const failures = dedupe(fails);
  return {
    failed: failures.length,
    total: null,
    summary: summary.line,
    failures,
  };
}

function cargo(lines: Line[]): TestResult | null {
  const hit = lastMatch(
    lines,
    /test result: FAILED\. (\d+) passed; (\d+) failed/
  );
  if (!hit) return null;
  const failures: TestFailure[] = [];
  for (let k = 0; k < lines.length; k++) {
    const m = /^---- (\S{1,200}) stdout ----$/.exec(lines[k].m);
    if (!m) continue;
    let file: string | null = null;
    let at: number | null = null;
    const quotes = [quote(lines[k])];
    for (let j = k + 1; j < Math.min(lines.length, k + 6); j++) {
      const loc = / panicked at (\S{1,300}\.rs):(\d+):\d+/.exec(lines[j].m);
      if (loc) {
        file = base(loc[1]);
        at = Number(loc[2]);
        quotes.push(quote(lines[j]));
        break;
      }
    }
    failures.push({ name: m[1], file, line: at, quotes });
  }
  const passed = Number(hit.m[1]);
  const failed = Number(hit.m[2]);
  return {
    failed,
    total: passed + failed,
    summary: hit.line,
    failures: dedupe(failures),
  };
}

const RUNNERS = [xctest, tap, jest, vitest, pytest, goTest, cargo];

function testsFinding(r: TestResult, passedByCode: boolean): SummaryFinding[] {
  if (passedByCode) {
    // The exit code said it passed: the counts are only reported, not
    // judged. Failures the output counts are said as the output's own word,
    // beside the code, so the two disagreeing is there to see
    const said = r.failed ?? r.failures.length;
    if (said > 0) {
      const what =
        r.total !== null
          ? `${said} of ${r.total} tests failed`
          : `${said} failed ${said === 1 ? "test" : "tests"}`;
      return [
        {
          text: `The output reports ${what}, though it ended with code 0.`,
          quotes: [quote(r.summary)],
        },
      ];
    }
    return r.total !== null
      ? [
          {
            text: `The output reports ${r.total} ${r.total === 1 ? "test" : "tests"}.`,
            quotes: [quote(r.summary)],
          },
        ]
      : [];
  }
  const f = r.failed ?? r.failures.length;
  const head =
    r.total !== null
      ? `${f} of ${r.total} tests failed.`
      : `${f} ${f === 1 ? "test" : "tests"} failed.`;
  const shown = r.failures.slice(0, FINDINGS_MAX - 1);
  const out: SummaryFinding[] = [{ text: head, quotes: [quote(r.summary)] }];
  for (const fail of shown) {
    const where =
      fail.file && fail.line !== null
        ? ` (${fail.file}, line ${fail.line})`
        : fail.file
          ? ` (${fail.file})`
          : "";
    out.push({ text: `${fail.name}${where}`, quotes: fail.quotes });
  }
  const more = r.failures.length - shown.length;
  if (more > 0) out[out.length - 1].text += `, and ${more} more`;
  return out;
}

const COMPILE =
  /^(.{1,240}?\.(?:swift|m|mm|c|cc|cpp|h|hpp|rs|go|ts|tsx|js|jsx|mjs|py|kt|java|cs))(?:[:(](\d+)(?:[:,]\d+)?\)?):? (?:fatal )?error(?: TS\d+)?: (.{1,300})$/;
/** tsc --pretty: "src/a.ts:12:5 - error TS2322: …" */
const TSC_PRETTY =
  /^(.{1,240}?\.(?:ts|tsx|js|jsx|mjs)):(\d+):\d+ - error TS\d+: (.{1,300})$/;
const RUSTC = /^error(?:\[E\d{4}\])?: (.{1,300})$/;
const RUST_AT = /^\s*--> (.{1,240}?\.rs):(\d+):\d+$/;

interface CompileError {
  file: string;
  line: number | null;
  message: string;
  quotes: SummaryQuote[];
}

function compile(lines: Line[]): SummaryFinding[] | null {
  const errors: CompileError[] = [];
  const seen = new Set<string>();
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k];
    let e: CompileError | null = null;
    const m = COMPILE.exec(l.m) ?? TSC_PRETTY.exec(l.m);
    if (m) {
      e = {
        file: base(m[1]),
        line: num(m[2]),
        message: m[3],
        quotes: [quote(l)],
      };
    } else {
      const r = RUSTC.exec(l.m);
      if (r && !/^could not compile/.test(r[1]) && !/^aborting/.test(r[1])) {
        for (let j = k + 1; j < Math.min(lines.length, k + 4); j++) {
          const at = RUST_AT.exec(lines[j].m);
          if (at) {
            e = {
              file: base(at[1]),
              line: Number(at[2]),
              message: r[1],
              quotes: [quote(l), quote(lines[j])],
            };
            break;
          }
        }
      }
    }
    if (!e) continue;
    const key = `${e.file}:${e.line}:${e.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    errors.push(e);
  }
  if (!errors.length) return null;
  const first = errors[0];
  const n = errors.length;
  const at =
    first.line !== null
      ? ` (${first.file}, line ${first.line})`
      : ` (${first.file})`;
  const quotes = errors.slice(0, 3).flatMap((e) => e.quotes);
  const failedLine = lines.find((l) => l.m.trim() === "** BUILD FAILED **");
  if (failedLine) quotes.push(quote(failedLine));
  return [
    {
      text: `The build stopped with ${n} ${n === 1 ? "error" : "errors"}. The first: ${first.message}${at}.`,
      quotes,
    },
  ];
}

/** The command's own summary; null while it is still going */
export function summarizeCommand(i: CommandSummaryInput): RunSummary | null {
  if (!isOver(i.state)) return null;
  let headline = headlineOf(i);
  if (i.logGone) headline += " Its output was cleared to save space.";
  else if (i.logSize === 0 && i.startedAt && i.endReason !== "error")
    headline += " It printed nothing.";
  const all: Line[] = i.lines.map((text, k) => ({
    text,
    m: text.length > MATCH_MAX ? text.slice(0, MATCH_MAX) : text,
    fromEnd: i.lines.length - 1 - k,
  }));
  const lines = all.slice(-SUMMARY_LINES);
  const end20 = lines.slice(-20);
  const passedByCode = i.state === "done";
  const ran = i.startedAt !== null;
  let shape: SummaryShape | null = null;
  let findings: SummaryFinding[] = [];

  if (ran && !passedByCode && i.state === "failed") {
    const killedLine = [...end20].reverse().find((l) => KILLED.test(l.m));
    const byCode =
      i.endReason === "exit" && (i.exitCode === 137 || i.exitCode === 9);
    const sig = i.endReason === "signal" ? (i.signal ?? null) : null;
    if (byCode || sig) {
      shape = "killed";
      findings = [
        {
          text: byCode
            ? `It was killed (code ${i.exitCode}).`
            : sig === "SIGKILL"
              ? "It was killed (SIGKILL)."
              : `It was stopped by ${sig}.`,
          quotes: killedLine ? [quote(killedLine)] : [],
        },
      ];
    } else if (i.endReason === "timeout") {
      shape = "timeout";
    } else if (i.exitCode === 127) {
      let nf: { line: Line; name: string } | null = null;
      for (const l of [...end20].reverse()) {
        for (const re of NOT_FOUND) {
          const m = re.exec(l.m);
          if (m) {
            nf = { line: l, name: m[1] };
            break;
          }
        }
        if (nf) break;
      }
      if (nf) {
        shape = "not_found";
        findings = [
          {
            text: `The shell couldn't find ${nf.name}.`,
            quotes: [quote(nf.line)],
          },
        ];
      }
    }
  }
  if (!shape && ran && (i.state === "failed" || passedByCode)) {
    for (const runner of RUNNERS) {
      const r = runner(lines);
      if (!r) continue;
      // A failed run whose tests all passed: the tests are not the story,
      // so what failed after them is looked for instead
      const none = !passedByCode && (r.failed ?? r.failures.length) === 0;
      const f = none ? [] : testsFinding(r, passedByCode);
      if (f.length) {
        shape = "tests";
        findings = f;
      }
      break;
    }
    if (!shape && i.state === "failed") {
      const c = compile(lines);
      if (c) {
        shape = "compile";
        findings = c;
      }
    }
    if (!shape && i.state === "failed") {
      const nofile = end20
        .map((l) => ({ l, m: NO_FILE.exec(l.m) }))
        .find((x) => x.m);
      if (nofile?.m) {
        shape = "no_file";
        findings = [
          {
            text: `It couldn't find ${missingPath(nofile.m[2])}.`,
            quotes: [quote(nofile.l)],
          },
        ];
      }
    }
    if (!shape && i.state === "failed") {
      // Only the output's words say so: said as a quote, not as a cause
      const killedLine = [...end20].reverse().find((l) => KILLED.test(l.m));
      if (killedLine) {
        shape = "killed";
        findings = [
          {
            text: 'Its output says "Killed" near the end.',
            quotes: [quote(killedLine)],
          },
        ];
      }
    }
  }

  const last =
    shape === null || shape === "timeout"
      ? lines
          .filter((l) => l.text.trim())
          .slice(-LAST_LINES)
          .map(quote)
      : [];

  const m = i.machineName;
  const next: string[] = [];
  if (i.state === "failed") {
    if (i.endReason === "lost") next.push(`If ${m} restarted, run it again.`);
    else if (i.endReason === "timeout")
      next.push(
        `Anything it started outside its process group may still be running on ${m}.`
      );
    else next.push("Nothing else ran after this step.");
  } else if (i.state === "stopped" && i.startedAt) {
    next.push("Its output so far is kept.");
  }
  if ((i.keptCount ?? 0) > 0)
    next.push("The files it kept are under Kept files.");

  return {
    headline,
    findings: findings.slice(0, FINDINGS_MAX),
    shape,
    next: next.length ? next.join(" ") : null,
    last,
  };
}

// ---- the other kinds of step, from stored fields only ----

export interface StepSummary {
  sentences: string[];
  /** Text a step reported, shown as text under its label */
  text: { label: string; body: string } | null;
}

const RESULT_MAX = 1200;
const clipBody = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

export type StepSummaryInput =
  | {
      kind: "queue";
      /** The waiting sentence, or how it ended there */
      line: string | null;
      state: string;
    }
  | {
      kind: "send";
      code: JobCode | null;
      error: string | null;
      state: string;
    }
  | {
      kind: "setup";
      durationMs: number | null;
      error: string | null;
      state: string;
    }
  | {
      kind: "work";
      state: JobState;
      durationMs: number | null;
      result: string | null;
      error: string | null;
      question: string | null;
    }
  | { kind: "question"; question: string | null }
  | {
      kind: "workflow";
      passed: number;
      failed: number;
      total: number;
    }
  | {
      kind: "script";
      state: string;
      exitCode: number | null;
      durationMs: number | null;
    }
  | { kind: "agent"; stateWord: string };

export function summarizeStep(i: StepSummaryInput): StepSummary {
  switch (i.kind) {
    case "queue":
      return { sentences: i.line ? [i.line] : [], text: null };
    case "send": {
      const out: string[] = [];
      if (i.state === "failed" && i.error) out.push(i.error);
      if (i.code) {
        const at = i.code.head ? ` at commit ${i.code.head.slice(0, 7)}` : "";
        const unsaved =
          i.code.unsaved > 0
            ? `, with ${i.code.unsaved} unsaved ${i.code.unsaved === 1 ? "file" : "files"}`
            : "";
        out.push(`It got the code${at}${unsaved}.`);
        const skipped = skippedLine(i.code);
        if (skipped) out.push(`${skipped}.`);
      }
      return { sentences: out, text: null };
    }
    case "setup":
      if (i.state === "failed" && i.error)
        return { sentences: [i.error], text: null };
      return {
        sentences:
          i.state === "passed" && i.durationMs !== null
            ? [`Its copy of the code was set up in ${took(i.durationMs)}.`]
            : [],
        text: null,
      };
    case "work": {
      if (i.state === "waiting") {
        return {
          sentences: ["Answer it in its chat."],
          text: i.question ? { label: "It asks", body: i.question } : null,
        };
      }
      if (i.state === "failed") {
        return {
          sentences: [],
          text: i.error
            ? {
                label: "What the job reported",
                body: clipBody(i.error, RESULT_MAX),
              }
            : null,
        };
      }
      const sentences =
        i.state === "done" && i.durationMs !== null
          ? [`It finished after ${took(i.durationMs)}.`]
          : [];
      return {
        sentences,
        text: i.result
          ? {
              label: "What the session said",
              body: clipBody(i.result, RESULT_MAX),
            }
          : null,
      };
    }
    case "question":
      return {
        sentences: ["Answer it in its chat."],
        text: i.question ? { label: "It asks", body: i.question } : null,
      };
    case "workflow": {
      const done = `${i.passed} of ${i.total} ${i.total === 1 ? "agent" : "agents"} finished`;
      return {
        sentences: [i.failed > 0 ? `${done}, ${i.failed} failed.` : `${done}.`],
        text: null,
      };
    }
    case "script": {
      if (i.exitCode === null) return { sentences: [], text: null };
      const after = i.durationMs !== null ? ` after ${took(i.durationMs)}` : "";
      return {
        sentences: [
          `It ended with code ${i.exitCode}${after}.`,
          "The Log tab holds its last lines.",
        ],
        text: null,
      };
    }
    case "agent":
      return {
        sentences: [i.stateWord, "Open the agent to see what it did."],
        text: null,
      };
  }
}
