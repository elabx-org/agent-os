/**
 * Find in chat: the whole conversation the chat can show, as the words it
 * shows them (the owner's text without the blocks AgentOS added, Claude's
 * text without Markdown marks, each tool step's plain line), matched as a
 * literal substring ignoring case and accents. The index is kept per row
 * and reused, so new output only indexes what changed: fast on a 500 turn
 * chat. Pure (tests/unit/chat-find.test.ts); the find bar draws it.
 */

import { splitImages } from "@/components/Composer/text";
import { splitUndoNotice } from "@/lib/queue/types";
import { splitAttachmentBlock } from "@/lib/session-attach-types";
import {
  lineCalls,
  lineWords,
  saysOutcome,
  type ResultWords,
} from "./result-words";
import { toolLines, type ResultItem, type Row } from "./rows";

/** Matches counted at most; the bar says "2,000+" */
export const FIND_CAP = 2_000;
/** Shorter queries search nothing */
export const FIND_MIN = 2;
/** The bar waits this long after a keystroke */
export const FIND_DEBOUNCE_MS = 120;

/** A message from the owner, as the chat's bubble shows it */
export function userWords(text: string): string {
  const notice = splitUndoNotice(text);
  const { text: typed } = splitAttachmentBlock(notice.text);
  return splitImages(typed).text;
}

/** Markdown as read: no heading hashes, emphasis, code ticks or link targets */
export function plainMarkdown(text: string): string {
  return text
    .replace(/^ {0,3}(`{3,}|~{3,}).*$/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^ {0,3}#{1,6}\s+/gm, "")
    .replace(/^ {0,3}>\s?/gm, "")
    .replace(/^(\s*)[-*+]\s+(\[[ xX]\]\s+)?/gm, "$1")
    .replace(/`+/g, "")
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([\s\S]*?\S)\1/g, "$2");
}

/**
 * A step's line as the chat shows it: the sentence, its end ("+38 −9",
 * "exit 1"), how it ended when the sentence doesn't say, and why
 */
export function shownLine(words: ResultWords): string {
  const sentence = words.parts.map((p) => p.text).join("");
  const failed = words.outcome === "failed" || words.outcome === "stopped";
  const how =
    failed && !saysOutcome(words)
      ? words.outcome === "stopped"
        ? ". Stopped"
        : ". Failed"
      : "";
  return [`${sentence}${words.end ? `, ${words.end}` : ""}${how}`, words.reason]
    .filter(Boolean)
    .map((t) => t!.replace(/[.\s]+$/, ""))
    .join(". ");
}

/** Each tool step's plain line, as the chat shows it */
export function toolsWords(
  row: Extract<Row, { kind: "tools" }>,
  results: ReadonlyMap<string, ResultItem>
): string[] {
  const lines = toolLines(row.tools, results);
  const calls = lineCalls(row.tools, results, lines);
  return lines.map((line) =>
    shownLine(lineWords(line, calls.get(line.id) ?? []))
  );
}

/** The text a row shows, for finding */
export function rowText(
  row: Row,
  results: ReadonlyMap<string, ResultItem>
): string {
  if (row.kind === "user") return userWords(row.text);
  if (row.kind === "tools") return toolsWords(row, results).join("\n");
  return plainMarkdown(row.text);
}

/** Lower case, accents and other marks gone: "Café" finds "cafe" */
export function fold(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

interface Entry {
  sig: string;
  text: string;
}

export type FindIndex = Map<string, Entry>;

function sigOf(row: Row, results: ReadonlyMap<string, ResultItem>): string {
  if (row.kind !== "tools") return `${row.kind}:${row.text.length}`;
  let done = 0;
  for (const t of row.tools) if (results.has(t.id)) done++;
  return `tools:${row.tools.length}:${done}`;
}

/**
 * The index for these rows, reusing the previous one's entries for rows
 * that haven't changed (same id, same length, same tools and results)
 */
export function updateIndex(
  previous: FindIndex | null,
  rows: readonly Row[],
  results: ReadonlyMap<string, ResultItem>
): FindIndex {
  const next: FindIndex = new Map();
  for (const row of rows) {
    const sig = sigOf(row, results);
    const old = previous?.get(row.id);
    next.set(
      row.id,
      old && old.sig === sig ? old : { sig, text: fold(rowText(row, results)) }
    );
  }
  return next;
}

/** One match: the row, and which match in that row (0 first) */
export interface FindMatch {
  rowId: string;
  n: number;
}

export interface FindResult {
  matches: FindMatch[];
  /** More than FIND_CAP */
  capped: boolean;
}

/**
 * Every match in row order, at most FIND_CAP. Past the cap the newest are
 * kept (the ones usually wanted): the search runs from the end
 */
export function findMatches(
  index: FindIndex,
  rows: readonly Pick<Row, "id">[],
  query: string
): FindResult {
  const q = fold(query.trim());
  if (q.length < FIND_MIN) return { matches: [], capped: false };
  const newestFirst: FindMatch[] = [];
  for (let r = rows.length - 1; r >= 0; r--) {
    const row = rows[r];
    const text = index.get(row.id)?.text;
    if (!text) continue;
    let count = 0;
    for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + q.length))
      count++;
    for (let n = count - 1; n >= 0; n--) {
      if (newestFirst.length >= FIND_CAP)
        return { matches: newestFirst.reverse(), capped: true };
      newestFirst.push({ rowId: row.id, n });
    }
  }
  return { matches: newestFirst.reverse(), capped: false };
}

/**
 * Where the current match is in a new list: the same match by identity
 * (row and number), never by position, so new output doesn't move it.
 * Gone: the first match in its row, else the first; -1 when none
 */
export function keepCurrent(
  matches: readonly FindMatch[],
  current: FindMatch | null
): number {
  if (!matches.length) return -1;
  if (!current) return 0;
  const same = matches.findIndex(
    (m) => m.rowId === current.rowId && m.n === current.n
  );
  if (same >= 0) return same;
  const row = matches.findIndex((m) => m.rowId === current.rowId);
  return row >= 0 ? row : 0;
}

/** The next (1) or previous (-1) match, wrapping round */
export function step(count: number, index: number, dir: 1 | -1): number {
  if (count <= 0) return -1;
  if (index < 0) return dir === 1 ? 0 : count - 1;
  return (index + dir + count) % count;
}

/** "3 of 17", "1 match", "No matches", "3 of 2,000+"; "" before a query */
export function findStatus(
  result: FindResult,
  index: number,
  query: string
): string {
  if (fold(query.trim()).length < FIND_MIN) return "";
  const total = result.matches.length;
  if (!total) return "No matches";
  const all = result.capped
    ? `the latest ${total.toLocaleString("en")}`
    : total.toLocaleString("en");
  if (total === 1 && !result.capped) return "1 match";
  return `${(index + 1).toLocaleString("en")} of ${all}`;
}

/**
 * Where a query falls in a text node's own characters, for marking it:
 * [start, end) pairs in the original text. Folding can change a
 * character's length, so the text is folded one character at a time
 */
export function matchRanges(text: string, query: string): [number, number][] {
  const q = fold(query.trim());
  if (q.length < FIND_MIN) return [];
  let folded = "";
  const origin: number[] = [];
  let i = 0;
  for (const ch of text) {
    const f = fold(ch);
    for (let k = 0; k < f.length; k++) origin.push(i);
    folded += f;
    i += ch.length;
  }
  origin.push(i);
  const out: [number, number][] = [];
  let from = 0;
  for (;;) {
    const at = folded.indexOf(q, from);
    if (at < 0) break;
    const start = origin[at];
    let end = origin[at + q.length];
    // The match ends inside a character: take all of it
    if (end === start) end = start + 1;
    out.push([start, end]);
    from = at + q.length;
  }
  return out;
}
