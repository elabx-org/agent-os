/**
 * A going pipeline step in everyday words, read from its own log: what it
 * is doing when the log says so in a way that can be read reliably (a
 * build tool's "Compiling", "x of y", test counts, an npm script), else
 * nothing (the page then says how long it has been running). Every pattern
 * is anchored with bounded repeats, lines are cut before they are looked
 * at, names that aren't plain are left out, and counts are said only when
 * every byte of the log was seen. Never sent to a chat. Pure.
 */

import {
  PROGRESS_CARRY_MAX,
  PROGRESS_LINE_MAX,
  PROGRESS_LINES,
  PROGRESS_WORDS_MAX,
} from "./types";

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]{0,32}[ -/]{0,8}[@-~]/g;
// eslint-disable-next-line no-control-regex
const OSC = /\x1b\][^\x07\x1b]{0,512}(?:\x07|\x1b\\)/g;
const CONTROL =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

const clip = (s: string) =>
  s.length > PROGRESS_WORDS_MAX
    ? `${s.slice(0, PROGRESS_WORDS_MAX - 1).trimEnd()}…`
    : s;

/** One log line as it shows: no colours, what a carriage return left, no controls */
export function cleanLogLine(raw: string): string {
  let line = raw.length > 8192 ? raw.slice(-8192) : raw;
  line = line.replace(OSC, "").replace(ANSI, "");
  const cr = line.lastIndexOf("\r");
  if (cr >= 0) line = line.slice(cr + 1);
  return line.replace(CONTROL, "").trimEnd().slice(0, PROGRESS_LINE_MAX);
}

// A name is one plain word, the way a build target or module is named: no
// spaces or full stops, so a log line can't make it read as a sentence
const TARGET = /^[A-Za-z_][\w+-]{0,39}$/;
const MODULE = /^([A-Za-z_][\w-]{0,39})(?:\s|$)/;

const P1 =
  /^\[(\d{1,6})\/(\d{1,6})\] (Compiling|Linking|Emitting module|Building|Write|Copying|Planning build|Applying)\b ?(.{0,300})$/;
const P2 = /^\[\s{0,2}(\d{1,3})%\] (Building|Linking|Built target|Scanning)\b/;
const P3 =
  /^(CompileSwift|SwiftCompile|CompileSwiftSources|SwiftEmitModule|CompileC|CompileAssetCatalog|CompileStoryboard|CompileXIB|Ld|CodeSign|PhaseScriptExecution|ProcessInfoPlistFile|CopySwiftLibs|GenerateDSYMFile)\b.{0,400}\(in target '([^']{1,80})' from project '[^']{1,80}'\)$/;
const P3B =
  /^\[([\w .+-]{1,60})\] (Compiling|Linking|Signing|Processing|Running script)\b/;
const TESTS = [
  /^Test Suite '[^']{1,120}' started at /,
  /^Test Case '[^']{1,240}' (passed|failed) \(/,
  /^[✔✘] Test .{1,240} (passed|failed)\b/,
  /^(not )?ok \d{1,6}\b/,
  /^(PASS|FAIL) +\S.{0,240}$/,
];
const P5 = /^> \S{1,120} ([\w:-]{1,40})$/;

/** A build tool's action, as one word for what it is doing */
function actionWords(action: string, target: string | null): string {
  const t = target && TARGET.test(target) ? ` ${target}` : "";
  if (/^(Compile|Swift)/.test(action) || action === "Compiling")
    return `Compiling${t}`;
  if (action === "Ld" || action === "Linking") return `Linking${t}`;
  if (action === "CodeSign" || action === "Signing") return `Signing${t}`;
  if (action === "PhaseScriptExecution" || action === "Running script")
    return t ? `Running a build script in${t}` : "Running a build script";
  return `Building${t}`;
}

export type Doing = { kind: "build"; words: string } | { kind: "tests" };

/** What the newest line that says so reads as; null when none does */
export function readDoing(lines: readonly string[]): Doing | null {
  const from = Math.max(0, lines.length - PROGRESS_LINES);
  for (let i = lines.length - 1; i >= from; i--) {
    const line = cleanLogLine(lines[i]);
    if (!line) continue;
    let m = P1.exec(line);
    if (m) {
      const x = Number(m[1]);
      const y = Number(m[2]);
      if (x >= 1 && x <= y) {
        const mod = m[3] === "Compiling" ? MODULE.exec(m[4] ?? "") : null;
        return {
          kind: "build",
          words: clip(
            mod
              ? `Compiling ${mod[1]}, ${x} of ${y} done`
              : `Building, ${x} of ${y} done`
          ),
        };
      }
      continue;
    }
    m = P2.exec(line);
    if (m) {
      const p = Number(m[1]);
      if (p <= 100) return { kind: "build", words: `Building, ${p}% done` };
      continue;
    }
    m = P3.exec(line);
    if (m) return { kind: "build", words: clip(actionWords(m[1], m[2])) };
    m = P3B.exec(line);
    if (m) return { kind: "build", words: clip(actionWords(m[2], m[1])) };
    if (TESTS.some((t) => t.test(line))) return { kind: "tests" };
    m = P5.exec(line);
    if (m) return { kind: "build", words: clip(`Running the ${m[1]} script`) };
  }
  return null;
}

/** Test counts over the whole log, in order, each byte once */
export interface Counts {
  offset: number;
  carry: string;
  passed: number;
  failed: number;
  unit: "tests" | "files" | null;
  /** Every byte was seen: false for good once anything was missed */
  reliable: boolean;
}

export const emptyCounts = (): Counts => ({
  offset: 0,
  carry: "",
  passed: 0,
  failed: 0,
  unit: null,
  reliable: true,
});

const PASS_LINES: [RegExp, "tests" | "files", boolean][] = [
  [/^Test Case '[^']{1,240}' passed \(/, "tests", true],
  [/^Test Case '[^']{1,240}' failed \(/, "tests", false],
  [/^✔ Test .{1,240} passed\b/, "tests", true],
  [/^✘ Test .{1,240} failed\b/, "tests", false],
  [/^ok \d{1,6}\b/, "tests", true],
  [/^not ok \d{1,6}\b/, "tests", false],
  [/^PASS +\S.{0,240}$/, "files", true],
  [/^FAIL +\S.{0,240}$/, "files", false],
];

function countLine(c: Counts, raw: string): void {
  const line = cleanLogLine(raw);
  for (const [re, unit, pass] of PASS_LINES) {
    if (!re.test(line)) continue;
    // One kind of count per step: a mix can't be read reliably
    if (c.unit && c.unit !== unit) {
      c.reliable = false;
      return;
    }
    c.unit = unit;
    if (pass) c.passed++;
    else c.failed++;
    return;
  }
}

/**
 * The counts with the next bytes of the log, read from `at`. A gap, a cut
 * (dropped bytes) or a held-back middle makes them unreliable for good
 */
export function foldCounts(
  state: Counts,
  text: string,
  at: number,
  bytes: number,
  log: { dropped: number; held: boolean }
): Counts {
  const c = { ...state };
  if (log.dropped > 0 || log.held || at !== c.offset) c.reliable = false;
  c.offset = at + bytes;
  if (!c.reliable) return { ...c, carry: "" };
  const all = c.carry + text;
  const parts = all.split("\n");
  const last = parts.pop() ?? "";
  for (const line of parts) countLine(c, line);
  c.carry = last.length > PROGRESS_CARRY_MAX ? "" : last;
  if (last.length > PROGRESS_CARRY_MAX) c.reliable = false;
  return c;
}

/** The test kind's words, from the counts */
export function testWords(c: Counts): string {
  if (c.reliable && c.passed + c.failed > 0) {
    const f = c.failed ? `, ${c.failed} failed` : "";
    return c.unit === "files"
      ? `Running tests: ${c.passed} files passed${f}`
      : `Running tests: ${c.passed} passed${f}`;
  }
  return "Running tests";
}

/** The going step's words from its newest lines and its counts */
export function doingWords(lines: readonly string[], c: Counts): string | null {
  const d = readDoing(lines);
  if (!d) return null;
  return d.kind === "tests" ? testWords(c) : d.words;
}

/** The median of the newest passed times (at most `take`), null under `min` */
export function usualMs(
  times: readonly number[],
  { min = 3, take = 10 }: { min?: number; take?: number } = {}
): number | null {
  const t = times.filter((x) => Number.isFinite(x) && x >= 0).slice(0, take);
  if (t.length < min) return null;
  const sorted = [...t].sort((a, b) => a - b);
  const mid = Math.floor((sorted.length - 1) / 2);
  return Math.round(sorted[mid] / 1000) * 1000;
}

/** The name of the next step that runs after `idx`; null: it is the last */
export function nextStepName(
  steps: readonly { name: string; reserved: boolean }[],
  idx: number
): string | null {
  for (let i = idx + 1; i < steps.length; i++)
    if (!steps[i].reserved) return steps[i].name;
  return null;
}
