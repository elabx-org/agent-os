/**
 * What a tool call did, in plain words: one line for the chat's tool card
 * under the new look ("Ran `npm test`, exit 0", "Edited Foo.ts +38 −9",
 * "Couldn't read Foo.swift. File does not exist."). The raw output stays one
 * tap away. Pure, so it's unit tested (tests/unit/result-words.test.ts).
 */

import {
  baseName,
  checkKind,
  type ResultItem,
  type ToolItem,
  type ToolLine,
} from "./rows";

export type Outcome = "running" | "ok" | "failed" | "stopped";

/** A piece of the sentence: plain words, a code chip, or a file name */
export interface WordPart {
  text: string;
  /** A command or pattern: shown as a quiet code chip */
  code?: boolean;
  /** A file or page: the full path or address, for the tooltip */
  name?: string;
  /** Secondary detail, shown quieter */
  quiet?: boolean;
}

export interface ResultWords {
  /** The sentence */
  parts: WordPart[];
  /** The whole line spoken: the sentence, the end, the reason */
  text: string;
  outcome: Outcome;
  /** A short fact at the end: "exit 0", "12 matches", "+38 −9" */
  end?: string;
  /** Failed or stopped: why, in one sentence */
  reason?: string;
  /** What "Show output" opens: the start of the result */
  raw?: string;
  /** The output was cut by the transcript reader: the rest is in the terminal */
  rawCut?: boolean;
}

/** One call of a line: the tool and its result once it has one */
export interface Call {
  tool: Pick<ToolItem, "name" | "summary" | "ask">;
  result?: Pick<ResultItem, "isError" | "preview" | "added" | "removed">;
}

/** The transcript reader keeps this many characters of a result
 *  (lib/claude-transcript PREVIEW_CHARS; a test checks they match) */
export const PREVIEW_CAP = 400;
/** Raw output lines shown before "Show all" */
export const RAW_LINES = 12;
const REASON_MAX = 140;

const plain = (text: string): WordPart => ({ text });
const code = (text: string): WordPart => ({ text, code: true });
const file = (path: string): WordPart => ({ text: baseName(path), name: path });

/** The first line of an error, as one short sentence */
export function failReason(preview: string): string {
  const lines = preview
    .replace(/<\/?tool_use_error>/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^Exit code \d+$/i.test(l));
  let first = (lines[0] ?? "").replace(/^Error:\s*/i, "").replace(/\s+/g, " ");
  if (!first) return "";
  if (first.length > REASON_MAX) first = `${first.slice(0, REASON_MAX - 1)}…`;
  if (/:$/.test(first)) first = `${first.slice(0, -1)}.`;
  else if (!/[.!?…]$/.test(first)) first = `${first}.`;
  // A program's own prefix ("curl: (56) …", "fatal: …") keeps its spelling
  if (/^[a-z][\w.+-]*:/.test(first)) return first;
  return first[0].toUpperCase() + first.slice(1);
}

/** "Exit code 2" at the start of a line, as a number */
export function exitCode(preview: string): number | null {
  const m = /^Exit code (\d+)/m.exec(preview);
  return m ? Number(m[1]) : null;
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

/** How many matches a search found, or null when it can't be told */
export function matchCount(
  name: "Grep" | "Glob",
  preview: string
): { n: number; unit: "file" | "match" } | null {
  const text = preview.trim();
  if (!text || /^No (files|matches) found/i.test(text))
    return { n: 0, unit: name === "Glob" ? "file" : "match" };
  const files = /^Found (\d+) files?/i.exec(text);
  if (files) return { n: Number(files[1]), unit: "file" };
  const matches =
    /^Found (\d+) (?:total )?(?:matches|match|occurrences?)/i.exec(text);
  if (matches) return { n: Number(matches[1]), unit: "match" };
  if (preview.length >= PREVIEW_CAP) return null;
  const n = text
    .split("\n")
    .filter((l) => l.trim() && !/^\(Results are truncated/i.test(l)).length;
  return { n, unit: name === "Glob" ? "file" : "match" };
}

function searchEnd(name: "Grep" | "Glob", preview: string): string | undefined {
  const count = matchCount(name, preview);
  if (!count) return undefined;
  if (count.n === 0) return count.unit === "file" ? "none found" : "no matches";
  return count.unit === "file"
    ? plural(count.n, "file")
    : plural(count.n, "match", "matches");
}

/** example.com/docs/… : host and path, cut to 40 characters */
export function shortUrl(url: string): string {
  const bare = url.replace(/^[a-z]+:\/\//i, "").replace(/^www\./i, "");
  const trimmed = bare.replace(/[?#].*$/, "").replace(/\/$/, "");
  return trimmed.length > 40 ? `${trimmed.slice(0, 39)}…` : trimmed || url;
}

function urlHost(url: string): string {
  return shortUrl(url).split("/")[0];
}

/** The answers in an AskUserQuestion result: "Q"="A" pairs */
function answers(preview: string): string | undefined {
  const found = [...preview.matchAll(/"[^"]*"="([^"]*)"/g)].map((m) => m[1]);
  return found.length ? found.join(", ") : undefined;
}

/** Claude Code's own words when the person stops a step: a whole line at
 *  the start, never a word anywhere in the output */
const INTERRUPTED = /^\[Request interrupted by user/m;
/** …and when the person says no to a step */
const REJECTED = /^The user doesn't want to (?:proceed|take this action)/m;

/** How a call ended, from its result */
function outcomeOf(result: Call["result"]): Outcome {
  if (!result) return "running";
  if (!result.isError) return "ok";
  return INTERRUPTED.test(result.preview) || REJECTED.test(result.preview)
    ? "stopped"
    : "failed";
}

function stoppedReason(preview: string): string {
  return INTERRUPTED.test(preview)
    ? "You stopped it."
    : "You said no to this step.";
}

/** Whether the sentence already says how it ended ("failed", "stopped") */
export function saysOutcome(w: Pick<ResultWords, "parts" | "outcome">) {
  const sentence = w.parts.map((p) => p.text).join("");
  if (w.outcome === "stopped") return /\bstopped\b/i.test(sentence);
  if (w.outcome === "failed")
    return /\bfailed\b/i.test(sentence) || /^Couldn't\b/.test(sentence);
  return false;
}

/** Put the parts, end and reason together as one spoken line */
function finish(w: Omit<ResultWords, "text">, spokenEnd?: string): ResultWords {
  const sentence = w.parts.map((p) => p.text).join("");
  const end = spokenEnd ?? w.end;
  const said = saysOutcome(w);
  const how =
    said || (w.outcome !== "stopped" && w.outcome !== "failed")
      ? ""
      : w.outcome === "stopped"
        ? ". Stopped"
        : ". Failed";
  const text = [`${sentence}${end ? `, ${end}` : ""}${how}`, w.reason]
    .filter(Boolean)
    .map((t) => t!.replace(/[.\s]+$/, ""))
    .join(". ");
  return { ...w, text };
}

/** The raw output for "Show output": the trimmed start, or nothing */
function rawOf(result: Call["result"]): Pick<ResultWords, "raw" | "rawCut"> {
  const raw = result?.preview?.replace(/\s+$/, "");
  if (!raw || !raw.trim()) return {};
  return { raw, rawCut: (result?.preview.length ?? 0) >= PREVIEW_CAP };
}

/** Running → doing, done → did, failed → couldn't */
function threeWay(
  outcome: Outcome,
  doing: WordPart[],
  did: WordPart[],
  failed: WordPart[]
): WordPart[] {
  return outcome === "running" ? doing : outcome === "ok" ? did : failed;
}

/** The reason for a failed or stopped call */
function reasonOf(
  outcome: Outcome,
  result: Call["result"]
): string | undefined {
  if (!result) return undefined;
  if (outcome === "stopped") return stoppedReason(result.preview);
  if (outcome === "failed") return failReason(result.preview) || undefined;
  return undefined;
}

function editEnd(
  added: number | undefined,
  removed: number | undefined,
  write: boolean
): { end?: string; spoken?: string } {
  if (added === undefined) return {};
  if (write && !removed)
    return { end: `+${added}`, spoken: plural(added, "line") + " written" };
  return {
    end: `+${added} −${removed ?? 0}`,
    spoken: `${plural(added, "line")} added, ${removed ?? 0} removed`,
  };
}

/** Labels for the check kinds rows.checkKind finds */
const CHECK_RUNNING: Record<string, string> = {
  "Type check": "Running the type check",
  Tests: "Running the tests",
  Lint: "Running lint",
  Build: "Running the build",
};
const CHECK_DONE: Record<string, [string, string]> = {
  "Type check": ["Type check passed", "Type check failed"],
  Tests: ["Tests passed", "Tests failed"],
  Lint: ["Lint passed", "Lint failed"],
  Build: ["Build finished", "Build failed"],
};

/** A check's failure as a count when the output says one */
function checkReason(what: string, preview: string): string | undefined {
  if (what === "Tests") {
    const failed =
      /(\d+) (?:failed|failing)\b/i.exec(preview) ??
      /^# fail (\d+)/m.exec(preview);
    const passed =
      /(\d+) (?:passed|passing)\b/i.exec(preview) ??
      /^# pass (\d+)/m.exec(preview);
    if (failed && Number(failed[1]) > 0) {
      const f = Number(failed[1]);
      if (passed) return `${f} of ${f + Number(passed[1])} tests failed.`;
      return `${plural(f, "test")} failed.`;
    }
  }
  if (what === "Type check") {
    const found = /Found (\d+) errors?/.exec(preview);
    const n = found
      ? Number(found[1])
      : (preview.match(/error TS\d+/g) ?? []).length;
    if (n > 0) return `${plural(n, "type error")}.`;
  }
  return failReason(preview) || undefined;
}

function checkPassedEnd(what: string, preview: string): string | undefined {
  if (what !== "Tests") return undefined;
  const passed =
    /(\d+) (?:passed|passing)\b/i.exec(preview) ??
    /^# pass (\d+)/m.exec(preview);
  return passed ? plural(Number(passed[1]), "test") : undefined;
}

/** One check run (tests, type check, lint, build) */
function checkWords(what: string, call: Call): ResultWords {
  const outcome = outcomeOf(call.result);
  const preview = call.result?.preview ?? "";
  const [ok, bad] = CHECK_DONE[what] ?? [`${what} passed`, `${what} failed`];
  const sentence =
    outcome === "running"
      ? (CHECK_RUNNING[what] ?? `Running ${what.toLowerCase()}`)
      : outcome === "ok"
        ? ok
        : outcome === "stopped"
          ? `${what} stopped`
          : bad;
  return finish({
    parts: [plain(sentence)],
    outcome,
    end:
      outcome === "ok"
        ? checkPassedEnd(what, preview)
        : outcome === "failed"
          ? exitEnd(preview)
          : undefined,
    reason:
      outcome === "failed"
        ? checkReason(what, preview)
        : reasonOf(outcome, call.result),
    ...(outcome !== "running" && rawOf(call.result)),
  });
}

function exitEnd(preview: string): string | undefined {
  const n = exitCode(preview);
  return n === null ? undefined : `exit ${n}`;
}

/** mcp__server__tool → "send message", "agent-os" */
function mcpName(name: string): { tool: string; server: string } | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  if (!m) return null;
  return { server: m[1], tool: m[2].replace(/_/g, " ") };
}

/** One tool call and its result, in plain words */
export function toolWords(
  tool: Call["tool"],
  result?: Call["result"]
): ResultWords {
  const outcome = outcomeOf(result);
  const preview = result?.preview ?? "";
  const s = tool.summary;
  const reason = reasonOf(outcome, result);
  const raw = outcome === "running" ? {} : rawOf(result);
  const base = { outcome, reason, ...raw };

  switch (tool.name) {
    case "Bash": {
      const what = checkKind(s);
      if (what) return checkWords(what, { tool, result });
      const bg = /running in (the )?background/i.test(preview);
      return finish({
        ...base,
        parts: threeWay(
          outcome,
          [plain("Running "), code(s)],
          [plain("Ran "), code(s)],
          outcome === "stopped"
            ? [plain("Stopped "), code(s)]
            : [code(s), plain(" failed")]
        ),
        end:
          outcome === "ok"
            ? bg
              ? "in the background"
              : "exit 0"
            : outcome === "failed"
              ? exitEnd(preview)
              : undefined,
        // The end already says "exit N"; the reason adds only what's new
        reason:
          outcome === "failed" ? failReason(preview) || undefined : reason,
      });
    }
    case "Read":
      return finish({
        ...base,
        parts: threeWay(
          outcome,
          [plain("Reading "), file(s)],
          [plain("Read "), file(s)],
          [plain("Couldn't read "), file(s)]
        ),
      });
    case "Grep":
    case "Glob": {
      const glob = tool.name === "Glob";
      return finish({
        ...base,
        parts: threeWay(
          outcome,
          [plain(glob ? "Looking for files like " : "Searching for "), code(s)],
          [plain(glob ? "Looked for files like " : "Searched for "), code(s)],
          [
            plain(glob ? "Search for files like " : "Search for "),
            code(s),
            plain(" failed"),
          ]
        ),
        end: outcome === "ok" ? searchEnd(tool.name, preview) : undefined,
      });
    }
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit": {
      const write = tool.name === "Write";
      const noun = tool.name === "NotebookEdit" ? "notebook " : "";
      const e =
        outcome === "ok" ? editEnd(result?.added, result?.removed, write) : {};
      return finish(
        {
          ...base,
          raw: outcome === "ok" ? undefined : base.raw,
          rawCut: outcome === "ok" ? undefined : base.rawCut,
          parts: threeWay(
            outcome,
            [plain(write ? `Writing ${noun}` : `Editing ${noun}`), file(s)],
            [plain(write ? `Wrote ${noun}` : `Edited ${noun}`), file(s)],
            [
              plain(write ? `Couldn't write ${noun}` : `Couldn't edit ${noun}`),
              file(s),
            ]
          ),
          end: e.end,
        },
        e.spoken
      );
    }
    case "TodoWrite":
    case "TaskCreate":
    case "TaskUpdate":
      return finish({
        ...base,
        raw: undefined,
        rawCut: undefined,
        parts: [
          plain(
            outcome === "running" ? "Updating the plan" : "Updated the plan"
          ),
        ],
      });
    case "Agent":
    case "Task":
    case "Workflow": {
      const label = tool.name === "Workflow" ? "Workflow" : "Sub-agent";
      return finish({
        ...base,
        parts:
          outcome === "failed"
            ? [plain(`${label} failed: ${s}`)]
            : [
                plain(
                  tool.name === "Workflow" ? `Workflow ${s}` : `Sub-agent: ${s}`
                ),
              ],
        end: outcome === "ok" ? "done" : undefined,
      });
    }
    case "WebFetch":
      return finish({
        ...base,
        parts: threeWay(
          outcome,
          [plain("Opening "), { text: shortUrl(s), name: s }],
          [plain("Read the page at "), { text: shortUrl(s), name: s }],
          [plain("Couldn't open "), { text: urlHost(s), name: s }]
        ),
      });
    case "WebSearch":
      return finish({
        ...base,
        parts: threeWay(
          outcome,
          [plain(`Searching the web for “${s}”`)],
          [plain(`Searched the web for “${s}”`)],
          [plain(`Web search for “${s}” failed`)]
        ),
      });
    case "AskUserQuestion": {
      const question = tool.ask?.question ?? s;
      const chose = outcome === "ok" ? answers(preview) : undefined;
      return finish({
        ...base,
        outcome: outcome === "failed" ? "stopped" : outcome,
        reason: outcome === "ok" ? undefined : "You skipped the question.",
        raw: undefined,
        rawCut: undefined,
        parts: [plain(`Asked you: ${question}`)],
        end: chose ? `You chose ${chose}` : undefined,
      });
    }
    case "ExitPlanMode": {
      // Asking for changes comes back as an error, but nothing failed;
      // any other error is a real failure
      if (outcome === "failed")
        return finish({
          ...base,
          parts: [plain("Sharing the plan failed")],
        });
      return finish({
        outcome: outcome === "running" ? "running" : "ok",
        parts: [
          plain(
            outcome === "running"
              ? "Shared a plan"
              : outcome === "ok"
                ? "You approved the plan"
                : "You asked for changes to the plan"
          ),
        ],
      });
    }
    case "Skill":
      return finish({ ...base, parts: [plain(`Used the ${s} skill`)] });
    case "SlashCommand":
      return finish({ ...base, parts: [plain("Ran "), code(s)] });
    case "BashOutput":
      return finish({
        ...base,
        parts: [plain("Checked a background command")],
      });
    case "KillShell":
    case "KillBash":
      return finish({
        ...base,
        parts: [plain("Stopped a background command")],
      });
    case "LS":
      return finish({ ...base, parts: [plain("Listed "), file(s)] });
  }

  const mcp = mcpName(tool.name);
  const name = mcp ? `${mcp.tool} (${mcp.server})` : tool.name;
  return finish({
    ...base,
    parts:
      outcome === "failed"
        ? [
            plain(
              `${mcp ? mcp.tool[0].toUpperCase() + mcp.tool.slice(1) : name} failed`
            ),
          ]
        : [
            plain(`Used ${name}`),
            ...(s && !mcp ? [{ text: ` ${s}`, quiet: true }] : []),
          ],
    end: outcome === "ok" ? "done" : undefined,
  });
}

/**
 * Each line's own calls, by walking the tools in order: rows.toolLines only
 * joins a call onto the line before, so a line's calls run from its first
 * call up to the next line's first call
 */
export function lineCalls(
  tools: readonly ToolItem[],
  results: ReadonlyMap<string, ResultItem>,
  lines: readonly Pick<ToolLine, "id">[]
): Map<string, Call[]> {
  const starts = new Set(lines.map((l) => l.id));
  const out = new Map<string, Call[]>();
  let current: Call[] | null = null;
  for (const tool of tools) {
    if (starts.has(tool.id)) {
      current = [];
      out.set(tool.id, current);
    }
    current?.push({ tool, result: results.get(tool.id) });
  }
  return out;
}

/** A grouped line of the tool card, in plain words */
export function lineWords(
  line: ToolLine,
  calls: readonly Call[] = []
): ResultWords {
  const first = calls[0];
  const failedCall = calls.find((c) => c.result?.isError);
  const failedTries = calls.filter((c) => c.result?.isError).length;
  const outcome: Outcome = line.running
    ? "running"
    : line.error
      ? outcomeOf(failedCall?.result ?? { isError: true, preview: "" })
      : "ok";

  switch (line.kind) {
    case "read": {
      if (line.files.length === 1)
        return toolWords(
          { name: "Read", summary: line.files[0] },
          line.running
            ? undefined
            : ((failedCall ?? first)?.result ?? {
                isError: line.error,
                preview: "",
              })
        );
      const n = line.files.length;
      const failedPath = failedCall?.tool.summary;
      return finish({
        outcome,
        parts:
          outcome === "running"
            ? [plain(`Reading ${n} files`)]
            : outcome === "ok"
              ? [plain(`Read ${n} files`)]
              : failedPath && failedTries === 1
                ? [
                    plain("Couldn't read "),
                    file(failedPath),
                    { text: ` (1 of ${n} files)`, quiet: true },
                  ]
                : [
                    plain(
                      `Couldn't read ${failedTries || "all"} of ${n} files`
                    ),
                  ],
        reason: reasonOf(outcome, failedCall?.result),
      });
    }
    case "search": {
      if (line.patterns.length === 1) {
        const name = first?.tool.name === "Glob" ? "Glob" : "Grep";
        return toolWords(
          { name, summary: line.patterns[0] },
          line.running
            ? undefined
            : (first?.result ?? { isError: line.error, preview: "" })
        );
      }
      const n = line.patterns.length;
      return finish({
        outcome,
        parts: [
          plain(
            outcome === "running"
              ? `Searching ${n} patterns`
              : outcome === "ok"
                ? `Searched ${n} patterns`
                : `Some of ${n} searches failed`
          ),
        ],
        reason: reasonOf(outcome, failedCall?.result),
      });
    }
    case "edit": {
      const name =
        first?.tool.name === "NotebookEdit"
          ? "NotebookEdit"
          : line.verb === "Wrote"
            ? "Write"
            : "Edit";
      // Calls on one file join one line: how it ended is the last call's
      // (a failed try then a good one reads as edited)
      const last = calls[calls.length - 1]?.result;
      const ended = calls.length ? !!last && !last.isError : !line.error;
      const words = toolWords(
        { name, summary: line.file },
        line.running
          ? undefined
          : !ended
            ? last?.isError
              ? last
              : (failedCall?.result ?? { isError: true, preview: "" })
            : {
                isError: false,
                preview: "",
                added: line.counted ? line.added : undefined,
                removed: line.counted ? line.removed : undefined,
              }
      );
      if (!ended || line.running || !failedTries) return words;
      return finish(
        {
          ...words,
          parts: [
            ...words.parts,
            {
              text: ` after ${failedTries === 1 ? "a failed try" : `${failedTries} failed tries`}`,
              quiet: true,
            },
          ],
        },
        line.counted
          ? editEnd(line.added, line.removed, name === "Write").spoken
          : undefined
      );
    }
    case "check":
      return checkWords(line.what, {
        tool: { name: "Bash", summary: line.command },
        result: line.running
          ? undefined
          : (first?.result ?? { isError: line.error, preview: "" }),
      });
    case "plan":
      return toolWords(
        { name: "TodoWrite", summary: "" },
        line.running ? undefined : { isError: false, preview: "" }
      );
    default:
      return toolWords(line.tool, line.result);
  }
}
