/**
 * Labs' Usage: reads Claude Code's transcripts (<root>/**\/*.jsonl) into
 * hourly totals, a little at a time. Each file is read on from where the
 * last pass stopped (its byte offset), only whole lines, and only lines
 * that carry token counts are parsed: what a chat said is never kept, only
 * the counts, the model, the hour, the folder and the chat's id. A pass
 * reads at most budgetBytes (newest files first), so the first pass over a
 * large history spreads over several. Malformed lines are skipped.
 *
 * The store is passed in (lib/usage/store.ts on the server, a map in the
 * tests). Server only: it reads files.
 */

import { promises as fsp, type Dirent } from "fs";
import path from "path";
import type { PassResult, TokenCounts } from "./types";

export const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;

/** A pass reads this much at most, across all files */
export const PASS_BUDGET = 64 * 1024 * 1024;
/** Files not written to for this long are noted as read without reading */
export const SKIP_OLDER_MS = 100 * DAY_MS;
/** Hourly totals are kept this long */
export const KEEP_MS = 400 * DAY_MS;
/** Message ids remembered per file, so a message written twice counts once */
export const RECENT_MAX = 64;
/** A line longer than this is skipped (a huge tool result, never counts) */
export const MAX_LINE = 16 * 1024 * 1024;
const CHUNK = 1024 * 1024;
/** Folders deep under the root (projects/<dir>/<chat>/subagents/...) */
const MAX_DEPTH = 6;
const MAX_FILES = 100_000;
const MARK = Buffer.from('"output_tokens"');

/** One message's counts, as read from a transcript line */
export interface UsageEntry extends TokenCounts {
  at: number;
  cwd: string;
  model: string;
  chat: string;
  /** message.id: the same message may be written on several lines */
  key: string | null;
}

/** One hour's totals for a folder, model and chat */
export interface HourRow extends TokenCounts {
  hour: number;
  cwd: string;
  model: string;
  chat: string;
  messages: number;
}

/** A message already counted, remembered by its id */
export interface Counted extends TokenCounts {
  k: string;
  hour: number;
  cwd: string;
  model: string;
  chat: string;
}

export interface FileState {
  path: string;
  /** -1 when the last pass stopped inside it: read on next time */
  size: number;
  mtime: number;
  offset: number;
  recent: Counted[];
}

export interface ScanStore {
  /** Every file read before; `recent` left empty (read with recent()) */
  files(): Map<string, FileState>;
  /** The message ids a file's last pass remembered */
  recent(path: string): Counted[];
  /** One transaction: the totals added, the files' new state, the gone */
  commit(
    rows: HourRow[],
    files: FileState[],
    gone: string[],
    now: number
  ): void;
}

const ZERO: TokenCounts = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite1h: 0,
};
const FIELDS = Object.keys(ZERO) as (keyof TokenCounts)[];

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;

const CHAT_ID = /^[\w-]{1,100}$/;

/**
 * The counts in one transcript line, or null when it has none (anything
 * but an assistant message with usage, Claude Code's "<synthetic>" notes,
 * or a line that isn't JSON). Reads type, timestamp, sessionId, cwd and
 * message.{id, model, usage}; nothing else
 */
export function parseUsageLine(
  text: string,
  fallback: { chat: string; cwd: string }
): UsageEntry | null {
  let line: unknown;
  try {
    line = JSON.parse(text);
  } catch {
    return null;
  }
  if (!line || typeof line !== "object") return null;
  const v = line as Record<string, unknown>;
  if (v.type !== "assistant") return null;
  const m = v.message as Record<string, unknown> | null | undefined;
  if (!m || typeof m !== "object") return null;
  const u = m.usage as Record<string, unknown> | null | undefined;
  if (!u || typeof u !== "object") return null;
  const model = typeof m.model === "string" ? m.model.trim().slice(0, 80) : "";
  if (!model || model === "<synthetic>") return null;
  const at = typeof v.timestamp === "string" ? Date.parse(v.timestamp) : NaN;
  if (!Number.isFinite(at)) return null;
  const cacheWrite = count(u.cache_creation_input_tokens);
  const split = u.cache_creation as Record<string, unknown> | null | undefined;
  const counts: TokenCounts = {
    input: count(u.input_tokens),
    output: count(u.output_tokens),
    cacheRead: count(u.cache_read_input_tokens),
    cacheWrite,
    cacheWrite1h:
      split && typeof split === "object"
        ? Math.min(cacheWrite, count(split.ephemeral_1h_input_tokens))
        : 0,
  };
  if (FIELDS.every((f) => counts[f] === 0)) return null;
  const chat =
    typeof v.sessionId === "string" && CHAT_ID.test(v.sessionId)
      ? v.sessionId
      : fallback.chat;
  const cwd =
    typeof v.cwd === "string" && v.cwd.startsWith("/") && v.cwd.length <= 1024
      ? v.cwd
      : fallback.cwd;
  const key = typeof m.id === "string" && m.id.length <= 200 ? m.id : null;
  return { ...counts, at, cwd, model, chat, key };
}

/** Hourly totals being gathered by a pass */
export class HourBuckets {
  private map = new Map<string, HourRow>();

  add(
    at: { hour: number; cwd: string; model: string; chat: string },
    counts: TokenCounts,
    messages: number
  ): void {
    const id = [at.hour, at.cwd, at.model, at.chat].join("\u0000");
    let row = this.map.get(id);
    if (!row) {
      row = { ...at, ...ZERO, messages: 0 };
      this.map.set(id, row);
    }
    for (const f of FIELDS) row[f] += counts[f];
    row.messages += messages;
  }

  rows(): HourRow[] {
    return [...this.map.values()];
  }
}

/**
 * Adds one entry. A message id seen lately adds only what grew since (a
 * later line of the same message may carry the final output count), to the
 * hour it was first counted in; an entry older than keepFrom is left out
 */
export function countEntry(
  entry: UsageEntry,
  recent: Counted[],
  buckets: HourBuckets,
  keepFrom: number
): void {
  if (entry.at < keepFrom) return;
  const seen = entry.key ? recent.find((c) => c.k === entry.key) : undefined;
  if (seen) {
    const grew: TokenCounts = { ...ZERO };
    let any = false;
    for (const f of FIELDS) {
      if (entry[f] > seen[f]) {
        grew[f] = entry[f] - seen[f];
        seen[f] = entry[f];
        any = true;
      }
    }
    if (any) buckets.add(seen, grew, 0);
    return;
  }
  const at = {
    hour: Math.floor(entry.at / HOUR_MS) * HOUR_MS,
    cwd: entry.cwd,
    model: entry.model,
    chat: entry.chat,
  };
  const counts: TokenCounts = {
    input: entry.input,
    output: entry.output,
    cacheRead: entry.cacheRead,
    cacheWrite: entry.cacheWrite,
    cacheWrite1h: entry.cacheWrite1h,
  };
  buckets.add(at, counts, 1);
  if (entry.key) {
    recent.push({ k: entry.key, ...at, ...counts });
    if (recent.length > RECENT_MAX)
      recent.splice(0, recent.length - RECENT_MAX);
  }
}

/**
 * Whole lines from `start`, until about `budget` bytes have been read (a
 * line under way is read to its end). Returns the offset after the last
 * whole line, so a line still being written is read again next time
 */
export async function readLines(
  file: string,
  start: number,
  budget: number,
  onLine: (line: Buffer) => void
): Promise<{ offset: number; bytes: number; done: boolean }> {
  const fh = await fsp.open(file, "r");
  try {
    const chunk = Buffer.allocUnsafe(CHUNK);
    let pos = start;
    let committed = start;
    let bytes = 0;
    let carry: Buffer | null = null;
    let skipping = false;
    while (bytes < budget || carry !== null || skipping) {
      const { bytesRead } = await fh.read(chunk, 0, CHUNK, pos);
      if (bytesRead === 0) return { offset: committed, bytes, done: true };
      bytes += bytesRead;
      const buf = chunk.subarray(0, bytesRead);
      let from = 0;
      let nl: number;
      while ((nl = buf.indexOf(10, from)) !== -1) {
        if (!skipping) {
          const piece = buf.subarray(from, nl);
          onLine(carry ? Buffer.concat([carry, piece]) : piece);
        }
        skipping = false;
        carry = null;
        from = nl + 1;
        committed = pos + nl + 1;
      }
      if (from < bytesRead && !skipping) {
        const rest = buf.subarray(from);
        carry = carry ? Buffer.concat([carry, rest]) : Buffer.from(rest);
        if (carry.length > MAX_LINE) {
          carry = null;
          skipping = true;
        }
      }
      pos += bytesRead;
    }
    return { offset: committed, bytes, done: false };
  } finally {
    await fh.close();
  }
}

interface Found {
  path: string;
  size: number;
  mtime: number;
}

/** Every *.jsonl under root, not following links; complete: false if capped */
export async function listTranscripts(
  root: string
): Promise<{ files: Found[]; complete: boolean }> {
  const files: Found[] = [];
  let complete = true;
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files.length >= MAX_FILES) {
        complete = false;
        return;
      }
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(full, depth + 1);
        else complete = false;
      } else if (e.isFile() && e.name.endsWith(".jsonl")) {
        try {
          const st = await fsp.stat(full);
          files.push({
            path: full,
            size: st.size,
            mtime: Math.floor(st.mtimeMs),
          });
        } catch {
          // gone since the listing
        }
      }
    }
  };
  await walk(root, 0);
  return { files, complete };
}

/** A chat's id from its file's name, for lines that don't carry one */
function chatOfFile(file: string): string {
  const base = path.basename(file, ".jsonl");
  return CHAT_ID.test(base) ? base : "unknown";
}

export interface PassOptions {
  root: string;
  store: ScanStore;
  now?: number;
  budgetBytes?: number;
  skipOlderMs?: number;
  keepMs?: number;
}

/** One pass: what changed since the last, newest files first, in budget */
export async function scanPass(opts: PassOptions): Promise<PassResult> {
  const now = opts.now ?? Date.now();
  const budget = opts.budgetBytes ?? PASS_BUDGET;
  const skipOlder = opts.skipOlderMs ?? SKIP_OLDER_MS;
  const keepFrom = now - (opts.keepMs ?? KEEP_MS);
  const known = opts.store.files();
  const { files, complete } = await listTranscripts(opts.root);

  const changed = files
    .filter((f) => {
      const st = known.get(f.path);
      return !st || st.size !== f.size || st.mtime !== f.mtime;
    })
    .sort((a, b) => b.mtime - a.mtime);

  const buckets = new HourBuckets();
  const updates: FileState[] = [];
  let bytes = 0;
  let read = 0;
  let messages = 0;
  let more = false;

  for (const f of changed) {
    const st = known.get(f.path);
    if (!st && f.mtime < now - skipOlder) {
      updates.push({ ...f, offset: f.size, recent: [] });
      continue;
    }
    // Shorter than what was read: written anew. What was counted stays
    if (st && f.size < st.offset) {
      updates.push({ ...f, offset: f.size, recent: [] });
      continue;
    }
    if (bytes >= budget) {
      more = true;
      break;
    }
    const recent = st ? opts.store.recent(f.path) : [];
    const fallback = { chat: chatOfFile(f.path), cwd: "unknown" };
    let result: { offset: number; bytes: number; done: boolean };
    try {
      result = await readLines(
        f.path,
        st?.offset ?? 0,
        budget - bytes,
        (line) => {
          if (line.indexOf(MARK) === -1) return;
          const entry = parseUsageLine(line.toString("utf8"), fallback);
          if (!entry) return;
          messages += 1;
          countEntry(entry, recent, buckets, keepFrom);
        }
      );
    } catch {
      // Unreadable now (gone, no permission): tried again next pass
      continue;
    }
    read += 1;
    bytes += result.bytes;
    if (!result.done) more = true;
    updates.push({
      path: f.path,
      size: result.done ? f.size : -1,
      mtime: f.mtime,
      offset: result.offset,
      recent,
    });
  }

  const seen = new Set(files.map((f) => f.path));
  const gone = complete ? [...known.keys()].filter((p) => !seen.has(p)) : [];
  opts.store.commit(buckets.rows(), updates, gone, now);
  return { files: files.length, read, bytes, messages, more };
}
