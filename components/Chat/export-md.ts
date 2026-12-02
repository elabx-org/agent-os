/**
 * Export chat: the conversation as a Markdown file to keep, built from the
 * same rows and words the chat shows. A short header, then each turn
 * (You / Claude), tool steps as their one plain line, code kept. Raw tool
 * output only when asked for (the chat keeps the start of each result, so
 * only that). The note only when asked for. Nothing goes to a server.
 * Pure (tests/unit/chat-export.test.ts).
 */

import { imageName, splitImages } from "@/components/Composer/text";
import { splitUndoNotice } from "@/lib/queue/types";
import { splitAttachmentBlock } from "@/lib/session-attach-types";
import { lineCalls, lineWords } from "./result-words";
import { shownLine } from "./find-model";
import { toolLines, type ResultItem, type Row } from "./rows";

/** The file stays under this; the oldest turns go first */
export const EXPORT_MAX_BYTES = 5 * 1024 * 1024;

export interface ExportInput {
  title: string;
  project?: string | null;
  /** The machine it runs on, or this server's name */
  machine?: string | null;
  rows: readonly Row[];
  results: ReadonlyMap<string, ResultItem>;
  /** Each step's raw output (the start the chat keeps) */
  includeRaw?: boolean;
  /** The owner's note, only when they ticked "Include my note" */
  note?: string | null;
  /** ms: when it was exported */
  now: number;
  /** The device's time zone */
  tz?: string;
  maxBytes?: number;
}

function zone(tz?: string): string | undefined {
  if (!tz) return undefined;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

const formats = new Map<string, Intl.DateTimeFormat>();

function formatter(kind: "day" | "time", tz?: string): Intl.DateTimeFormat {
  const key = `${kind}:${tz ?? ""}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(
      "en-GB",
      kind === "day"
        ? {
            day: "numeric",
            month: "short",
            year: "numeric",
            timeZone: zone(tz),
          }
        : {
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23",
            timeZone: zone(tz),
          }
    );
    formats.set(key, f);
  }
  return f;
}

/** "2 Dec 2026" */
export function dayText(ms: number, tz?: string): string {
  return formatter("day", tz).format(ms);
}

/** "09:14" */
export function timeText(ms: number, tz?: string): string {
  return formatter("time", tz).format(ms);
}

const stamp = (ms: number, tz?: string) =>
  `${dayText(ms, tz)}, ${timeText(ms, tz)}`;

function rowMs(row: Row): number {
  const ts = row.kind === "tools" ? row.tools[0]?.ts : row.ts;
  return Date.parse(ts ?? "");
}

/** A fence longer than any run of backticks in the text */
function fence(text: string): string {
  const longest = Math.max(
    2,
    ...[...text.matchAll(/`+/g)].map((m) => m[0].length)
  );
  return "`".repeat(longest + 1);
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * A message's own code blocks closed by its end, so one left open (a pasted
 * half log) can't swallow every heading after it
 */
export function closeFences(text: string): string {
  let open: string | null = null;
  for (const line of text.split("\n")) {
    const m = FENCE.exec(line);
    if (!m) continue;
    const run = m[1];
    if (!open) open = run;
    else if (run[0] === open[0] && run.length >= open.length) open = null;
  }
  return open ? `${text}\n${open}` : text;
}

/** A header field on one line, with no HTML in it */
function field(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** The owner's message as the chat shows it, pictures named */
function userMarkdown(text: string): string {
  const { text: typed } = splitAttachmentBlock(splitUndoNotice(text).text);
  const split = splitImages(typed);
  const pictures = [
    ...split.images.map((p) => `[Picture: ${imageName(p)}]`),
    ...Array.from({ length: split.pasted }, () => "[Picture]"),
  ];
  return [split.text && closeFences(split.text), ...pictures]
    .filter(Boolean)
    .join("\n\n");
}

function toolsMarkdown(
  row: Extract<Row, { kind: "tools" }>,
  results: ReadonlyMap<string, ResultItem>,
  includeRaw: boolean
): string {
  const lines = toolLines(row.tools, results);
  const calls = lineCalls(row.tools, results, lines);
  const out: string[] = [];
  for (const line of lines) {
    const words = lineWords(line, calls.get(line.id) ?? []);
    out.push(`- ${shownLine(words)}`);
    if (includeRaw && words.raw) {
      const f = fence(words.raw);
      const body = words.raw
        .split("\n")
        .map((l) => `    ${l}`)
        .join("\n");
      out.push(`    ${f}text\n${body}\n    ${f}`);
    }
  }
  return out.join("\n");
}

interface Turn {
  text: string;
}

/** The turns, each a block of Markdown starting at a message from the owner */
function turnBlocks(input: ExportInput): Turn[] {
  const { rows, results, tz } = input;
  const turns: Turn[] = [];
  let parts: string[] = [];
  let speaker: "you" | "claude" | null = null;
  let day: string | null = null;
  const flush = () => {
    if (parts.length) turns.push({ text: parts.join("\n\n") });
    parts = [];
  };
  for (const row of rows) {
    const ms = rowMs(row);
    const known = Number.isFinite(ms);
    if (row.kind === "user") flush();
    if (known) {
      const d = dayText(ms, tz);
      if (d !== day) {
        if (day !== null) parts.push(`### ${d}`);
        day = d;
      }
    }
    const at = known ? ` · ${timeText(ms, tz)}` : "";
    if (row.kind === "user") {
      speaker = "you";
      parts.push(`## You${at}`, userMarkdown(row.text) || "_(empty message)_");
    } else if (row.kind === "summary") {
      speaker = null;
      const quoted = row.text
        .trim()
        .split("\n")
        .map((l) => (l ? `> ${l}` : ">"))
        .join("\n");
      parts.push(`> Earlier conversation summarised\n>\n${quoted}`);
    } else {
      if (speaker !== "claude") {
        parts.push(`## Claude${at}`);
        speaker = "claude";
      }
      parts.push(
        row.kind === "assistant"
          ? closeFences(row.text.trim())
          : toolsMarkdown(row, results, !!input.includeRaw)
      );
    }
  }
  flush();
  return turns;
}

const sizeText = (max: number) =>
  max >= 1024 * 1024
    ? `${Math.round(max / 1024 / 1024)} MB`
    : `${Math.round(max / 1024)} KB`;

const bytes = (text: string) => new TextEncoder().encode(text).length;

export function exportMarkdown(input: ExportInput): string {
  const { rows, tz, now } = input;
  const first = rows.map(rowMs).find(Number.isFinite);
  const last = [...rows].reverse().map(rowMs).find(Number.isFinite);
  const title = field(input.title) || "Chat";
  const facts = [
    input.project && `- Project: ${field(input.project)}`,
    input.machine && `- Machine: ${field(input.machine)}`,
    first !== undefined && `- Started: ${stamp(first, tz)}`,
    last !== undefined && `- Last message: ${stamp(last, tz)}`,
    `- Exported from AgentOS: ${stamp(now, tz)}`,
  ].filter(Boolean);
  let header = `# ${title}\n\n${facts.join("\n")}\n`;
  const note = input.note?.trim();
  if (note) header += `\n## My note\n\n${closeFences(note)}\n`;
  header += "\n---\n";

  const turns = turnBlocks(input);
  if (!turns.length) return `${header}\nNo messages yet.\n`;

  const max = input.maxBytes ?? EXPORT_MAX_BYTES;
  const sizes = turns.map((t) => bytes(t.text) + 2);
  let total = bytes(header) + 200 + sizes.reduce((a, b) => a + b, 0);
  let dropped = 0;
  while (total > max && dropped < turns.length - 1) {
    total -= sizes[dropped];
    dropped++;
  }
  const kept = turns.slice(dropped).map((t) => t.text);
  const cut = dropped
    ? `\nThe first ${dropped.toLocaleString("en")} turn${dropped === 1 ? " is" : "s are"} left out to keep the file under ${sizeText(max)}.\n`
    : "";
  return `${header}${cut}\n${kept.join("\n\n")}\n`;
}

/** "<slug>-chat-YYYY-MM-DD.md"; "long-chat-2026-12-02.md", not "chat-chat" */
export function exportFileName(title: string, date: Date): string {
  const slug =
    title
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "") || "agentos-chat";
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const name = /(^|-)chat$/.test(slug) ? slug : `${slug}-chat`;
  return `${name}-${y}-${m}-${d}.md`;
}

/**
 * How the file reaches the owner. "download": a link with download (a
 * desktop browser; the Mac app saves it to Downloads). "share": the
 * system's share sheet, which can save to Files. "copy": Copy only (the
 * iOS app can't save a file the page makes)
 */
export type SaveMethod = "download" | "share" | "copy";

export function saveMethod(client: {
  /** The iOS app (lib/native-bridge.ts isNative) */
  native: boolean;
  /** The Mac app */
  mac: boolean;
  /** navigator.canShare({files}) is true */
  canShareFiles: boolean;
  /** A touch layout: a phone or the Duo in a browser */
  touch: boolean;
}): SaveMethod {
  if (client.native) return client.canShareFiles ? "share" : "copy";
  if (client.mac) return "download";
  if (client.touch && client.canShareFiles) return "share";
  return "download";
}

/** What the sheet says when it can only copy */
export const COPY_ONLY_LINE =
  "Saving a file isn't available in the iOS app yet. Copy it, then paste it where you keep notes.";
