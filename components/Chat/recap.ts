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

import { lineCalls, lineWords, type ResultWords } from "./result-words";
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

function rowStart(row: Row): string | undefined {
  return row.kind === "tools" ? row.tools[0]?.ts : row.ts;
}

function rowEnd(row: Row): string | undefined {
  return row.kind === "tools" ? row.tools[row.tools.length - 1]?.ts : row.ts;
}

/** Runs of rows that each start at a message from the owner */
export function splitTurns(rows: readonly Row[]): Row[][] {
  const turns: Row[][] = [];
  for (const row of rows) {
    if (row.kind === "user" || !turns.length) turns.push([row]);
    else turns[turns.length - 1].push(row);
  }
  return turns;
}

function turnMs(turn: readonly Row[]): number {
  const a = Date.parse(rowStart(turn[0]) ?? "");
  const b = Date.parse(rowEnd(turn[turn.length - 1]) ?? "");
  return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, b - a) : 0;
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
    for (const line of lines)
      out.push({ line, words: lineWords(line, calls.get(line.id) ?? []) });
  }
  return out;
}

function sentence(words: ResultWords): string {
  return words.parts.map((p) => p.text).join("");
}

const bare = (text: string) => text.replace(/[.\s]+$/, "");

function editLines(said: readonly Said[]): RecapLine[] {
  // How each file ended: the last line about it
  const files = new Map<string, Said>();
  for (const s of said) {
    if (s.line.kind !== "edit") continue;
    files.set(s.line.file, s);
  }
  const ok = [...files.values()].filter((s) => s.words.outcome === "ok");
  const failed = [...files.values()].filter(
    (s) => s.words.outcome === "failed"
  );
  const out: RecapLine[] = [];
  if (ok.length) {
    // Numbers only when every edited file's were counted
    const counted = ok.every((s) => s.line.kind === "edit" && s.line.counted);
    let added = 0;
    let removed = 0;
    for (const s of ok) {
      if (s.line.kind !== "edit") continue;
      added += s.line.added;
      removed += s.line.removed;
    }
    out.push({
      text: `Edited ${plural(ok.length, "file")}${counted ? `, +${added} −${removed}` : ""}`,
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
  if (asking && status === "waiting")
    return { text: "Now waiting for your permission", tone: "wait" };
  const last = rows[rows.length - 1];
  if (last?.kind === "tools") {
    const tool = last.tools[last.tools.length - 1];
    if (tool?.name === "AskUserQuestion" && !results.has(tool.id))
      return { text: "Now waiting for your answer", tone: "wait" };
  }
  if (eventKind === "limited")
    return { text: "Stopped at a usage limit", tone: "bad" };
  if (status === "waiting" || status === "idle")
    return { text: "Done. Waiting for your next message", tone: "info" };
  return null;
}

export function recapFor(input: RecapInput): Recap {
  const { rows, results, from } = input;
  const none: Recap = { show: false, lines: [], turns: 0, workedMs: 0 };
  if (from < 0 || from >= rows.length) return none;
  const part = rows.slice(from);
  const turns = splitTurns(part);
  const workedMs = turns.reduce((sum, t) => sum + turnMs(t), 0);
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
  const lines: RecapLine[] = [
    {
      text: `Claude worked for ${workedText(workedMs)}${turns.length > 1 ? ` over ${turns.length} turns` : ""}`,
      tone: "info",
    },
    ...editLines(said),
    ...checkLines(said),
  ];
  if (now) lines.push(now);
  return {
    show: true,
    lines: lines.slice(0, 6),
    turns: turns.length,
    workedMs,
  };
}
