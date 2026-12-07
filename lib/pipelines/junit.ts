/**
 * Test reports of a pipeline step: a JUnit XML file a step leaves in the
 * run's copy of the code, read into counts, the failed tests with their
 * messages, and how long they took. The reading is deliberately small: no
 * document type at all (a file that declares one, or any entity, is not
 * read), only XML's five named characters and numeric ones, a size cap per
 * file and in all, and a cap on how many tests are read. Nothing in a
 * report is ever followed or fetched. Pure and client-safe: the machine
 * reads, the page and the tests share the words.
 */

import type { TestCase, TestSummary } from "./types";

/** One report file at most, in bytes */
export const REPORT_FILE_MAX = 4 * 1024 * 1024;
/** All of one step's report files together at most */
export const REPORT_TOTAL_MAX = 8 * 1024 * 1024;
/** Report files one step reads at most */
export const REPORT_FILES_MAX = 20;
/** Test cases read at most; the rest are left out and the summary says so */
export const TESTS_READ_MAX = 20_000;
/** Failed tests the page shows */
export const TESTS_SHOWN = 50;
export const SLOWEST_SHOWN = 5;
export const MESSAGE_MAX = 500;
const NAME_MAX = 200;
/** Tags looked at at most in one file: a file of nothing but tags stops here */
const TAGS_MAX = 400_000;

/** Where a step's report is looked for when it names none */
export const AUTO_REPORTS = ["**/junit*.xml", "test-results/**/*.xml"];

export type ReadResult =
  | { ok: true; cases: ParsedCase[]; partial: boolean }
  | { ok: false; why: "too_big" | "doctype" | "not_junit" | "broken" };

export interface ParsedCase {
  name: string;
  suite: string | null;
  ms: number | null;
  outcome: "passed" | "failed" | "skipped";
  message: string | null;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

const clean = (s: string, max: number) => {
  const one = s.replace(CONTROL, "").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/**
 * XML's own characters only: &amp; &lt; &gt; &quot; &apos; and &#…; Any
 * other entity is left as its text, never looked up
 */
export function decodeText(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(
    /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,4});/g,
    (m, e) => {
      if (e[0] === "#") {
        const code =
          e[1] === "x" || e[1] === "X"
            ? parseInt(e.slice(2), 16)
            : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : "";
      }
      return NAMED[e] ?? m;
    }
  );
}

const ATTR = /([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;

function attrsOf(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  ATTR.lastIndex = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = ATTR.exec(text)) && n++ < 50) {
    out[m[1]] = decodeText(m[3] ?? m[4] ?? "");
  }
  return out;
}

function seconds(v: string | undefined): number | null {
  if (v === undefined) return null;
  const n = Number(v.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0 && n < 1e7 ? Math.round(n * 1000) : null;
}

/** One JUnit XML text, read into its test cases */
export function readJunit(text: string): ReadResult {
  if (typeof text !== "string") return { ok: false, why: "broken" };
  if (new TextEncoder().encode(text).length > REPORT_FILE_MAX)
    return { ok: false, why: "too_big" };
  // No document type, so no entity can be declared, let alone expanded
  if (/<!DOCTYPE|<!ENTITY|<!ELEMENT|<!ATTLIST/i.test(text))
    return { ok: false, why: "doctype" };
  const cases: ParsedCase[] = [];
  const suites: string[] = [];
  let current: ParsedCase | null = null;
  /** Inside a failure, error or skipped of the current case: its body text */
  let body: { into: ParsedCase; text: string } | null = null;
  let partial = false;
  let sawJunit = false;
  let tags = 0;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    if (body && lt > i && body.text.length < MESSAGE_MAX * 2)
      body.text += text.slice(i, Math.min(lt, i + MESSAGE_MAX * 2));
    if (++tags > TAGS_MAX) {
      partial = true;
      break;
    }
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end < 0) return { ok: false, why: "broken" };
      i = end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      if (end < 0) return { ok: false, why: "broken" };
      if (body && body.text.length < MESSAGE_MAX * 2)
        body.text += text.slice(
          lt + 9,
          Math.min(end, lt + 9 + MESSAGE_MAX * 2)
        );
      i = end + 3;
      continue;
    }
    if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2);
      if (end < 0) return { ok: false, why: "broken" };
      i = end + 2;
      continue;
    }
    if (text.startsWith("<!", lt)) return { ok: false, why: "doctype" };
    const gt = text.indexOf(">", lt + 1);
    if (gt < 0) return { ok: false, why: "broken" };
    const raw = text.slice(lt + 1, gt);
    i = gt + 1;
    const closing = raw.startsWith("/");
    const selfClosing = raw.endsWith("/");
    const inner = raw.slice(closing ? 1 : 0, selfClosing ? -1 : undefined);
    const nameEnd = inner.search(/[\s/]|$/);
    const tag = inner.slice(0, nameEnd).toLowerCase();
    if (closing) {
      if (tag === "testsuite") suites.pop();
      else if (tag === "testcase") {
        current = null;
        body = null;
      } else if (
        (tag === "failure" || tag === "error" || tag === "skipped") &&
        body
      ) {
        if (!body.into.message) {
          const said = clean(decodeText(body.text), MESSAGE_MAX);
          if (said) body.into.message = said;
        }
        body = null;
      }
      continue;
    }
    if (tag === "testsuites") {
      sawJunit = true;
      continue;
    }
    if (tag === "testsuite") {
      sawJunit = true;
      const a = attrsOf(inner.slice(nameEnd));
      if (!selfClosing) suites.push(clean(a.name ?? "", NAME_MAX));
      continue;
    }
    if (tag === "testcase") {
      sawJunit = true;
      if (cases.length >= TESTS_READ_MAX) {
        partial = true;
        current = null;
        continue;
      }
      const a = attrsOf(inner.slice(nameEnd));
      const c: ParsedCase = {
        name: clean(a.name ?? "", NAME_MAX) || "A test",
        suite:
          clean(a.classname ?? "", NAME_MAX) ||
          suites[suites.length - 1] ||
          null,
        ms: seconds(a.time),
        outcome: "passed",
        message: null,
      };
      cases.push(c);
      current = selfClosing ? null : c;
      continue;
    }
    if (
      current &&
      (tag === "failure" || tag === "error" || tag === "skipped")
    ) {
      const a = attrsOf(inner.slice(nameEnd));
      if (tag === "skipped") {
        if (current.outcome === "passed") current.outcome = "skipped";
      } else current.outcome = "failed";
      const said = clean(a.message ?? "", MESSAGE_MAX);
      if (said && (tag !== "skipped" || current.outcome === "skipped"))
        current.message = said;
      if (!selfClosing) body = { into: current, text: "" };
    }
  }
  if (!sawJunit) return { ok: false, why: "not_junit" };
  return { ok: true, cases, partial };
}

/** The report files read together, as the page shows them */
export function summarize(
  files: readonly { path: string; read: ReadResult }[]
): TestSummary | null {
  const cases: ParsedCase[] = [];
  const used: string[] = [];
  let partial = false;
  for (const f of files) {
    if (!f.read.ok) continue;
    used.push(f.path);
    partial ||= f.read.partial;
    for (const c of f.read.cases) {
      if (cases.length >= TESTS_READ_MAX) {
        partial = true;
        break;
      }
      cases.push(c);
    }
  }
  if (used.length === 0 || cases.length === 0) return null;
  const count = (o: ParsedCase["outcome"]) =>
    cases.filter((c) => c.outcome === o).length;
  const timed = cases.filter((c) => c.ms !== null);
  const asCase = (c: ParsedCase): TestCase => ({
    name: c.name,
    suite: c.suite,
    ms: c.ms,
    message: c.message,
  });
  return {
    passed: count("passed"),
    failed: count("failed"),
    skipped: count("skipped"),
    ms: timed.length ? timed.reduce((t, c) => t + (c.ms ?? 0), 0) : null,
    failures: cases
      .filter((c) => c.outcome === "failed")
      .slice(0, TESTS_SHOWN)
      .map(asCase),
    slowest: cases
      .filter((c) => c.outcome === "passed" && c.ms !== null && c.ms > 0)
      .sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0))
      .slice(0, SLOWEST_SHOWN)
      .map(asCase),
    files: used.slice(0, REPORT_FILES_MAX),
    partial,
  };
}

const count = (v: unknown, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null;
const str = (v: unknown, max: number) =>
  typeof v === "string" ? clean(v, max) : null;

function cleanCase(v: unknown): TestCase | null {
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  const name = str(c.name, NAME_MAX);
  if (!name) return null;
  return {
    name,
    suite: str(c.suite, NAME_MAX) || null,
    ms: count(c.ms, 1e10),
    message: str(c.message, MESSAGE_MAX) || null,
  };
}

/** A summary as another machine (or a stored row) says it, field by field; null when wrong */
export function cleanTestSummary(v: unknown): TestSummary | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const passed = count(o.passed, TESTS_READ_MAX * REPORT_FILES_MAX);
  const failed = count(o.failed, TESTS_READ_MAX * REPORT_FILES_MAX);
  const skipped = count(o.skipped, TESTS_READ_MAX * REPORT_FILES_MAX);
  if (passed === null || failed === null || skipped === null) return null;
  const list = (x: unknown, max: number) =>
    Array.isArray(x)
      ? x
          .slice(0, max)
          .map(cleanCase)
          .filter((c): c is TestCase => c !== null)
      : [];
  return {
    passed,
    failed,
    skipped,
    ms: o.ms === null ? null : count(o.ms, 1e12),
    failures: list(o.failures, TESTS_SHOWN),
    slowest: list(o.slowest, SLOWEST_SHOWN),
    files: Array.isArray(o.files)
      ? o.files
          .slice(0, REPORT_FILES_MAX)
          .map((f) => str(f, 300))
          .filter((f): f is string => !!f)
      : [],
    partial: o.partial === true,
  };
}

/** A stored summary (machine_jobs.tests); null when none or unreadable */
export function parseTests(raw: string | null | undefined): TestSummary | null {
  if (!raw) return null;
  try {
    return cleanTestSummary(JSON.parse(raw));
  } catch {
    return null;
  }
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** "118 passed, 2 failed, 1 skipped" */
export function testCounts(t: TestSummary): string {
  return [
    `${t.passed} passed`,
    t.failed ? `${t.failed} failed` : null,
    t.skipped ? `${t.skipped} skipped` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * A failed step's plain line from its report: "2 tests failed: Login
 * keeps the name, Search finds nothing". null when no test failed
 */
export function failedTestsLine(t: TestSummary): string | null {
  if (t.failed === 0) return null;
  const names = t.failures.slice(0, 3).map((c) => c.name);
  const more = t.failed - names.length;
  return `${plural(t.failed, "test", "tests")} failed: ${names.join(", ")}${
    more > 0 ? ` and ${more} more` : ""
  }`;
}

// ---- where a report is ----

/**
 * A report path or pattern as a step names it: inside the code, plain
 * parts, * ? and ** only. null when it can't be one
 */
export function cleanReportPattern(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const text = v.trim();
  if (!text || text.length > max || text !== v) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\\[\]{}!]/.test(text)) return null;
  if (text.startsWith("/") || text.startsWith("~")) return null;
  const parts = text.split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || p === ".git"))
    return null;
  if (parts.some((p) => p.includes("**") && p !== "**")) return null;
  return text;
}

/** A pattern as a test for a path inside the code */
export function patternTest(pattern: string): (rel: string) => boolean {
  let re = "^";
  const parts = pattern.split("/");
  parts.forEach((p, i) => {
    const last = i === parts.length - 1;
    if (p === "**") {
      re += last ? ".*" : "(?:[^/]+/)*";
      return;
    }
    re += p
      .split("")
      .map((ch) =>
        ch === "*"
          ? "[^/]*"
          : ch === "?"
            ? "[^/]"
            : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&")
      )
      .join("");
    if (!last) re += "/";
  });
  const r = new RegExp(`${re}$`);
  return (rel) => r.test(rel);
}
