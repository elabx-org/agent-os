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
/** Longer lines are read for their counts without a full JSON parse */
export const FAST_LINE = 256 * 1024;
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
  if (text.length > FAST_LINE) return usageFrom(extractLine(text), fallback);
  let line: unknown;
  try {
    line = JSON.parse(text);
  } catch {
    return null;
  }
  return usageFrom(line, fallback);
}

/** The JSON string starting at the quote at `open`, or null */
function stringAt(text: string, open: number): string | null {
  let i = open + 1;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === 92) i += 2;
    else if (c === 34) break;
    else i += 1;
  }
  try {
    const value = JSON.parse(text.slice(open, i + 1));
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/** The string value of `"key":"…"`, the first after `from` or the last */
function stringField(
  text: string,
  key: string,
  where: { from: number } | "last"
): string | null {
  const needle = `"${key}":"`;
  const at =
    where === "last"
      ? text.lastIndexOf(needle)
      : text.indexOf(needle, where.from);
  return at < 0 ? null : stringAt(text, at + needle.length - 1);
}

/** The flat object value of the last `"key":{…}` (usage has no deep nesting) */
function lastObject(text: string, key: string): unknown {
  const needle = `"${key}":{`;
  const at = text.lastIndexOf(needle);
  if (at < 0) return null;
  const open = at + needle.length - 1;
  let depth = 0;
  for (let i = open; i < text.length && i < open + 4096; i++) {
    const c = text.charCodeAt(i);
    if (c === 34) {
      // skip a string
      i += 1;
      while (i < text.length && text.charCodeAt(i) !== 34)
        i += text.charCodeAt(i) === 92 ? 2 : 1;
    } else if (c === 123) depth += 1;
    else if (c === 125 && --depth === 0) {
      try {
        return JSON.parse(text.slice(open, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * A very long line (a big file written by a tool) without parsing all of
 * it: an assistant line's message opens with its id, role and model, and
 * its usage is the message's last key, after the content; the time is the
 * line's last key. Anything else gives null and the line is skipped
 */
function extractLine(text: string): unknown {
  const msg = text.indexOf('"message":{');
  if (msg < 0) return null;
  if (!text.slice(msg, msg + 400).includes('"role":"assistant"')) return null;
  const top = { from: 0 };
  const inMessage = { from: msg };
  return {
    type: "assistant",
    timestamp: stringField(text, "timestamp", "last"),
    sessionId: stringField(text.slice(0, msg), "sessionId", top),
    cwd: stringField(text.slice(0, msg), "cwd", top),
    message: {
      id: stringField(text, "id", inMessage),
      model: stringField(text, "model", inMessage),
      usage: lastObject(text, "usage"),
    },
  };
}

/** The counts in a parsed line (see parseUsageLine) */
function usageFrom(
  line: unknown,
  fallback: { chat: string; cwd: string }
): UsageEntry | null {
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

/** Yields to the event loop; setImmediate lets I/O and timers run first */
export const yieldToLoop = () =>
  new Promise<void>((resolve) => setImmediate(resolve));

export interface PacerOptions {
  /** ms, monotonic (performance.now); a test passes its own */
  now?: () => number;
  yieldFn?: () => Promise<void>;
  /** Work between two yields, at most about this long */
  sliceMs?: number;
  /** Work a pass may do in all (its waits for the disk not counted) */
  workMs?: number;
}

/** A pass never holds the event loop longer than a slice: see step() */
export const SLICE_MS = 8;
/** The work in one pass; with a pass a second while catching up, the share
 * of the server's time a long history takes */
export const PASS_WORK_MS = 150;

/**
 * Keeps a pass's work in slices: step() yields once a slice is used up,
 * waited() notes a pause (a read from disk) that already let the loop run,
 * over() says the pass has used its work time
 */
export class Pacer {
  private readonly now: () => number;
  private readonly yieldFn: () => Promise<void>;
  readonly sliceMs: number;
  readonly workMs: number;
  private sliceStart: number;
  private worked = 0;
  yields = 0;
  longestSlice = 0;

  constructor(opts: PacerOptions = {}) {
    this.now = opts.now ?? (() => performance.now());
    this.yieldFn = opts.yieldFn ?? yieldToLoop;
    this.sliceMs = opts.sliceMs ?? SLICE_MS;
    this.workMs = opts.workMs ?? PASS_WORK_MS;
    this.sliceStart = this.now();
  }

  private close(): void {
    const slice = this.now() - this.sliceStart;
    this.worked += slice;
    if (slice > this.longestSlice) this.longestSlice = slice;
  }

  /** Work done so far, the slice under way included */
  spent(): number {
    return this.worked + (this.now() - this.sliceStart);
  }

  over(): boolean {
    return this.spent() >= this.workMs;
  }

  /** Yields when the slice is used up; cheap otherwise */
  async step(): Promise<void> {
    if (this.now() - this.sliceStart < this.sliceMs) return;
    this.close();
    this.yields += 1;
    await this.yieldFn();
    this.sliceStart = this.now();
  }

  /** Around an await that let the loop run (a read): a new slice after it */
  async waited<T>(promise: Promise<T>): Promise<T> {
    this.close();
    try {
      return await promise;
    } finally {
      this.sliceStart = this.now();
    }
  }
}

/**
 * Whole lines from `start`, in 1 MB reads, stopping at a line's end once
 * `budget` bytes have been taken or the pacer's work time is used (a line
 * under way is read to its end). Yields between lines whenever a slice is
 * used up. Returns the offset after the last whole line, so a line still
 * being written is read again next time
 */
export async function readLines(
  file: string,
  start: number,
  budget: number,
  pacer: Pacer,
  onLine: (line: Buffer) => void
): Promise<{ offset: number; bytes: number; done: boolean }> {
  const fh = await pacer.waited(fsp.open(file, "r"));
  try {
    const chunk = Buffer.allocUnsafe(CHUNK);
    let pos = start;
    let committed = start;
    let carry: Buffer[] = [];
    let carryLength = 0;
    let skipping = false;
    const stop = () => committed - start >= budget || pacer.over();
    for (;;) {
      const { bytesRead } = await pacer.waited(fh.read(chunk, 0, CHUNK, pos));
      if (bytesRead === 0)
        return { offset: committed, bytes: committed - start, done: true };
      const buf = chunk.subarray(0, bytesRead);
      let from = 0;
      let nl: number;
      while ((nl = buf.indexOf(10, from)) !== -1) {
        if (!skipping) {
          const piece = buf.subarray(from, nl);
          onLine(
            carryLength
              ? Buffer.concat([...carry, piece], carryLength + piece.length)
              : piece
          );
        }
        skipping = false;
        carry = [];
        carryLength = 0;
        from = nl + 1;
        committed = pos + nl + 1;
        if (stop())
          return { offset: committed, bytes: committed - start, done: false };
        await pacer.step();
      }
      if (from < bytesRead && !skipping) {
        // The rest of the chunk starts a line: kept (copied, the chunk is
        // reused) until its end arrives, unless it grows too long
        carry.push(Buffer.from(buf.subarray(from)));
        carryLength += bytesRead - from;
        if (carryLength > MAX_LINE) {
          carry = [];
          carryLength = 0;
          skipping = true;
        }
      }
      pos += bytesRead;
      await pacer.step();
    }
  } finally {
    await fh.close();
  }
}

export interface Found {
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
  pacer?: Pacer;
  /**
   * The files still to read from the pass before (its `pending`): no
   * walk of the whole folder while catching up
   */
  pending?: Found[];
}

export interface PassOutcome extends PassResult {
  /** Changed files not reached yet, newest first; empty when none */
  pending: Found[];
  /** Work time and the longest stretch without a yield (ms) */
  workMs: number;
  longestSliceMs: number;
}

/** Files noted unread (too old, written anew) in one transaction each */
const NOTE_BATCH = 200;

/**
 * One pass: what changed since the last, newest files first, within the
 * byte budget and the pacer's work time. Each file's totals and new
 * offset are written together in a transaction of their own
 */
export async function scanPass(opts: PassOptions): Promise<PassOutcome> {
  const now = opts.now ?? Date.now();
  const budget = opts.budgetBytes ?? PASS_BUDGET;
  const skipOlder = opts.skipOlderMs ?? SKIP_OLDER_MS;
  const keepFrom = now - (opts.keepMs ?? KEEP_MS);
  const pacer = opts.pacer ?? new Pacer();
  const known = opts.store.files();
  await pacer.step();

  let listing: Found[];
  let gone: string[] = [];
  if (opts.pending) {
    listing = opts.pending;
  } else {
    const { files, complete } = await pacer.waited(listTranscripts(opts.root));
    const seen = new Set(files.map((f) => f.path));
    if (complete) gone = [...known.keys()].filter((p) => !seen.has(p));
    listing = files;
  }
  const changed = listing
    .filter((f) => {
      const st = known.get(f.path);
      return !st || st.size !== f.size || st.mtime !== f.mtime;
    })
    .sort((a, b) => b.mtime - a.mtime);
  await pacer.step();

  let bytes = 0;
  let read = 0;
  let messages = 0;
  let noted: FileState[] = [];
  const flushNoted = () => {
    if (noted.length) opts.store.commit([], noted, [], now);
    noted = [];
  };
  if (gone.length) opts.store.commit([], [], gone, now);

  let i = 0;
  for (; i < changed.length; i++) {
    const f = changed[i];
    const st = known.get(f.path);
    // Too old to matter, or shorter than what was read (written anew: what
    // was counted stays): noted without reading
    if ((!st && f.mtime < now - skipOlder) || (st && f.size < st.offset)) {
      noted.push({ ...f, offset: f.size, recent: [] });
      if (noted.length >= NOTE_BATCH) {
        flushNoted();
        await pacer.step();
      }
      continue;
    }
    if (bytes >= budget || pacer.over()) break;
    const recent = st ? opts.store.recent(f.path) : [];
    const buckets = new HourBuckets();
    const fallback = { chat: chatOfFile(f.path), cwd: "unknown" };
    let result: { offset: number; bytes: number; done: boolean };
    try {
      result = await readLines(
        f.path,
        st?.offset ?? 0,
        budget - bytes,
        pacer,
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
    opts.store.commit(
      buckets.rows(),
      [
        {
          path: f.path,
          size: result.done ? f.size : -1,
          mtime: f.mtime,
          offset: result.offset,
          recent,
        },
      ],
      [],
      now
    );
    await pacer.step();
    // Stopped inside it: it is the first to read next time
    if (!result.done) break;
  }
  flushNoted();

  const pending = changed.slice(i);
  return {
    files: listing.length,
    read,
    bytes,
    messages,
    more: pending.length > 0,
    pending,
    workMs: pacer.spent(),
    longestSliceMs: pacer.longestSlice,
  };
}
