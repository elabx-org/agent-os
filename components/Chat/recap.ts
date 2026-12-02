/**
 * "While you were away": a few plain lines about what happened in a chat
 * since the owner last looked, worked out from the rows the chat already
 * shows. No model call and no request: the same words the chat uses
 * (rows.ts toolLines, result-words.ts lineWords), so the two never
 * disagree. It never claims more than the transcript shows: only a step
 * that ended well counts as done, numbers only when they were counted,
 * and when the loaded part can't tell, it says less.
 * Pure (tests/unit/chat-recap.test.ts).
 */

import {
  lineCalls,
  lineWords,
  type Call,
  type ResultWords,
} from "./result-words";
import { toolLines, type ResultItem, type Row, type ToolLine } from "./rows";

export type RecapTone = "ok" | "bad" | "info" | "wait";

export interface RecapLine {
  text: string;
  tone: RecapTone;
}

export interface Recap {
  /** Enough happened for a card: two turns or more, or 10 minutes of work */
  show: boolean;
  lines: RecapLine[];
  turns: number;
  workedMs: number;
}

export interface RecapInput {
  rows: readonly Row[];
  results: ReadonlyMap<string, ResultItem>;
  /** Where the new part starts (lib/attention/rules.ts newPartStart) */
  from: number;
  /** The chat is cut and its first loaded row is already new: more happened */
  truncatedBefore?: boolean;
  /** The session's status now: running, waiting, idle… */
  status?: string | null;
  /** A prompt is up, as the server knows (the mark's asking) */
  asking?: boolean;
  eventKind?: string | null;
}

/** Enough work for a card on its own */
export const RECAP_MIN_MS = 10 * 60 * 1000;

const CHECKS = ["Tests", "Type check", "Lint", "Build"];

/** Runs of rows that each start at a message from the owner */
export function splitTurns(rows: readonly Row[]): Row[][] {
  const turns: Row[][] = [];
  for (const row of rows) {
    if (row.kind === "user" || !turns.length) turns.push([row]);
    else turns[turns.length - 1].push(row);
  }
  return turns;
}

/**
 * A gap this long inside a turn is not counted as work: the transcript
 * can't tell a long build from a wait for permission, so it says less
 */
export const RECAP_GAP_MS = 30 * 60 * 1000;

/** Every time stamp in a turn, in order */
function turnTimes(turn: readonly Row[]): number[] {
  const out: number[] = [];
  for (const row of turn) {
    const stamps = row.kind === "tools" ? row.tools.map((t) => t.ts) : [row.ts];
    for (const ts of stamps) {
      const t = Date.parse(ts ?? "");
      if (Number.isFinite(t)) out.push(t);
    }
  }
  return out;
}

/** A turn's work: its span without the long gaps, and whether one was left out */
function turnWork(turn: readonly Row[]): { ms: number; gap: boolean } {
  const times = turnTimes(turn);
  let ms = 0;
  let gap = false;
  for (let i = 1; i < times.length; i++) {
    const d = Math.max(0, times[i] - times[i - 1]);
    if (d > RECAP_GAP_MS) gap = true;
    else ms += d;
  }
  return { ms, gap };
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

/** "under a minute", "24 minutes", "1 hour 40 minutes" */
export function workedText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes <= 90) return plural(minutes, "minute");
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${plural(h, "hour")} ${plural(m, "minute")}` : plural(h, "hour");
}

interface Said {
  line: ToolLine;
  words: ResultWords;
  calls: readonly Call[];
}

/** Every tool line in the part, with the chat's words for it */
function saidLines(
  rows: readonly Row[],
  results: ReadonlyMap<string, ResultItem>
): Said[] {
  const out: Said[] = [];
  for (const row of rows) {
    if (row.kind !== "tools") continue;
    const lines = toolLines(row.tools, results);
    const calls = lineCalls(row.tools, results, lines);
    for (const line of lines) {
      const own = calls.get(line.id) ?? [];
      out.push({ line, words: lineWords(line, own), calls: own });
    }
  }
  return out;
}

function sentence(words: ResultWords): string {
  return words.parts.map((p) => p.text).join("");
}

const bare = (text: string) => text.replace(/[.\s]+$/, "");

function editLines(said: readonly Said[]): RecapLine[] {
  // Every call that changed a file counts, however many times the file was
  // edited; a failure counts only when no later edit of that file worked
  const files = new Map<
    string,
    { edited: boolean; counted: boolean; failedLast: boolean }
  >();
  let added = 0;
  let removed = 0;
  for (const s of said) {
    if (s.line.kind !== "edit") continue;
    const f = files.get(s.line.file) ?? {
      edited: false,
      counted: true,
      failedLast: false,
    };
    files.set(s.line.file, f);
    for (const c of s.calls) {
      if (!c.result) continue;
      if (c.result.isError) {
        f.failedLast = true;
        continue;
      }
      f.failedLast = false;
      f.edited = true;
      if (c.result.added === undefined) f.counted = false;
      added += c.result.added ?? 0;
      removed += c.result.removed ?? 0;
    }
  }
  const all = [...files.values()];
  const edited = all.filter((f) => f.edited);
  const failed = all.filter((f) => f.failedLast);
  const out: RecapLine[] = [];
  if (edited.length) {
    // Numbers only when every change was counted
    const counted = edited.every((f) => f.counted);
    out.push({
      text: `Edited ${plural(edited.length, "file")}${counted ? `, +${added} −${removed}` : ""}`,
      tone: "ok",
    });
  }
  if (failed.length)
    out.push({
      text: `${plural(failed.length, "edit")} failed`,
      tone: "bad",
    });
  return out;
}

/** Which step a line is, so a later good run of it clears a failure */
function stepKey(line: ToolLine): string | null {
  switch (line.kind) {
    case "tool":
    case "agent":
      return `${line.tool.name}:${line.tool.summary}`;
    case "read":
      return `read:${line.files.join("\n")}`;
    case "search":
      return `search:${line.patterns.join("\n")}`;
    case "plan":
      return "plan";
    default:
      return null;
  }
}

/**
 * Any other step that failed and was not run again with success: a build
 * through a command the checks don't name, a tool, an agent. The card is
 * never silent about a failure the chat shows.
 */
function otherFailures(said: readonly Said[]): RecapLine[] {
  const last = new Map<string, Said>();
  for (const s of said) {
    const key = stepKey(s.line);
    if (key) last.set(key, s);
  }
  const failed = [...last.values()].filter((s) => s.words.outcome === "failed");
  if (!failed.length) return [];
  const s = failed[failed.length - 1];
  const head = bare(sentence(s.words));
  const one = s.words.reason ? `${head}: ${bare(s.words.reason)}` : head;
  return [
    {
      text:
        failed.length === 1
          ? one
          : `${plural(failed.length, "step")} failed. The last: ${one}`,
      tone: "bad",
    },
  ];
}

function checkLines(said: readonly Said[]): RecapLine[] {
  const last = new Map<string, Said>();
  for (const s of said) {
    if (s.line.kind === "check" && CHECKS.includes(s.line.what))
      last.set(s.line.what, s);
  }
  const bad: RecapLine[] = [];
  const rest: RecapLine[] = [];
  for (const what of CHECKS) {
    const s = last.get(what);
    if (!s) continue;
    const { words } = s;
    if (words.outcome === "ok") rest.push({ text: words.text, tone: "ok" });
    else if (words.outcome === "running")
      rest.push({ text: bare(sentence(words)), tone: "wait" });
    else {
      const head = bare(sentence(words));
      bad.push({
        text: words.reason ? `${head}: ${bare(words.reason)}` : head,
        tone: "bad",
      });
    }
  }
  return [...bad, ...rest].slice(0, 2);
}

/** Where things stand now, or null when it can't tell */
function nowLine(
  rows: readonly Row[],
  results: ReadonlyMap<string, ResultItem>,
  input: RecapInput
): RecapLine | null {
  const { status, asking, eventKind } = input;
  if (status === "running") return { text: "Still working", tone: "wait" };
  const last = rows[rows.length - 1];
  const tool =
    last?.kind === "tools" ? last.tools[last.tools.length - 1] : undefined;
  // A step with no result yet: it is waiting on the owner, never done
  const open = !!tool && !results.has(tool.id);
  if (open && tool?.name === "AskUserQuestion")
    return { text: "Now waiting for your answer", tone: "wait" };
  if (asking && status === "waiting")
    return { text: "Now waiting for your permission", tone: "wait" };
  if (open)
    return status === "waiting"
      ? { text: "Now waiting for you", tone: "wait" }
      : null;
  if (eventKind === "limited")
    return { text: "Stopped at a usage limit", tone: "bad" };
  if (status === "waiting" || status === "idle")
    return { text: "Done. Waiting for your next message", tone: "info" };
  return null;
}

/** At most this many lines between the first and the last */
const MIDDLE_MAX = 4;

export function recapFor(input: RecapInput): Recap {
  const { rows, results, from } = input;
  const none: Recap = { show: false, lines: [], turns: 0, workedMs: 0 };
  if (from < 0 || from >= rows.length) return none;
  const part = rows.slice(from);
  const turns = splitTurns(part);
  const work = turns.map(turnWork);
  const workedMs = work.reduce((sum, w) => sum + w.ms, 0);
  const longWait = work.some((w) => w.gap);
  const now = nowLine(rows, results, input);

  if (input.truncatedBefore) {
    // What is loaded isn't all that happened: no counts it can't stand behind
    const lines: RecapLine[] = [
      {
        text: "More happened than is loaded here. Scroll up to read it all.",
        tone: "info",
      },
    ];
    if (now) lines.push(now);
    return { show: true, lines, turns: turns.length, workedMs };
  }

  const show = turns.length >= 2 || workedMs >= RECAP_MIN_MS;
  if (!show) return { ...none, turns: turns.length, workedMs };

  const said = saidLines(part, results);
  const middle = [
    ...editLines(said),
    ...checkLines(said),
    ...otherFailures(said),
  ];
  // Too many: failures stay, the rest goes from the end
  for (let i = middle.length - 1; middle.length > MIDDLE_MAX && i >= 0; i--)
    if (middle[i].tone !== "bad") middle.splice(i, 1);
  const lines: RecapLine[] = [
    {
      text: `Claude worked for ${longWait ? "about " : ""}${workedText(workedMs)}${turns.length > 1 ? ` over ${turns.length} turns` : ""}${longWait ? ", not counting long waits" : ""}`,
      tone: "info",
    },
    ...middle.slice(0, MIDDLE_MAX),
  ];
  if (now) lines.push(now);
  return {
    show: true,
    lines,
    turns: turns.length,
    workedMs,
  };
}
