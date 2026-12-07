/**
 * Labs' "Bring in chats from the terminal": the Claude Code conversations
 * on this server that no AgentOS session owns, found under
 * <CLAUDE_CONFIG_DIR>/projects/<folder>/<session id>.jsonl.
 *
 * Bounded: only <projects>/<folder>/<uuid>.jsonl (sub-agents' own files
 * and anything deeper are left alone), the newest OUTSIDE_CAP files that
 * no session owns, and of each only its first and last READ_BYTES. A link
 * anywhere under the projects folder is never followed (each AI account's
 * own folder links its projects here: those are read once, here), and a
 * file is opened with O_NOFOLLOW. Nothing is ever written, moved or
 * removed. The list carries a title and counts only; the preview the
 * first and last few messages, for the owner's page. Server only.
 */

import fs from "fs";
import path from "path";
import { claudeDir, entryItems, sessionMetaDirs } from "./claude-transcript";
import { getDb } from "./db";
import { projectMapper } from "./usage/server";
import {
  CLAUDE_SESSION_ID,
  cleanTitle,
  type OutsideChat,
  type OutsideList,
  type OutsidePreview,
  type OutsidePreviewItem,
} from "./outside-chats-types";

/** The newest this many unowned transcripts are read */
export const OUTSIDE_CAP = 300;
/** Bytes read from each end of a transcript */
export const READ_BYTES = 64 * 1024;
/** Files looked at in the folder walk, at most */
const MAX_FILES = 50_000;
/** Messages at each end of the preview, and each one's length */
const PREVIEW_COUNT = 3;
const PREVIEW_CHARS = 600;
const FILE_NAME =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;

/** <CLAUDE_CONFIG_DIR>/projects */
export function projectsRoot(): string {
  return path.join(claudeDir(), "projects");
}

interface Found {
  id: string;
  file: string;
  size: number;
  mtime: number;
}

/** Every <root>/<folder>/<uuid>.jsonl, links skipped; complete: false if capped */
function listFiles(root: string): { files: Found[]; complete: boolean } {
  const files: Found[] = [];
  let dirs: fs.Dirent[];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return { files, complete: true };
  }
  for (const dir of dirs) {
    // A link (to a folder or anywhere else) is a Dirent that isn't a directory
    if (!dir.isDirectory()) continue;
    const folder = path.join(root, dir.name);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= MAX_FILES) return { files, complete: false };
      if (!entry.isFile()) continue;
      const match = FILE_NAME.exec(entry.name);
      if (!match) continue;
      const file = path.join(folder, entry.name);
      try {
        const st = fs.lstatSync(file);
        if (!st.isFile()) continue;
        files.push({
          id: match[1],
          file,
          size: st.size,
          mtime: Math.floor(st.mtimeMs),
        });
      } catch {
        // Gone since the listing
      }
    }
  }
  return { files, complete: true };
}

/** The transcript of one conversation, never through a link */
export function findOutsideFile(
  id: string,
  root: string = projectsRoot()
): Found | null {
  if (!CLAUDE_SESSION_ID.test(id)) return null;
  let dirs: fs.Dirent[];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const file = path.join(root, dir.name, `${id}.jsonl`);
    try {
      const st = fs.lstatSync(file);
      if (st.isFile())
        return { id, file, size: st.size, mtime: Math.floor(st.mtimeMs) };
    } catch {
      // Not in this folder
    }
  }
  return null;
}

/** Bytes [from, from + length) of a file that isn't a link */
function readAt(file: string, from: number, length: number): Buffer {
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
  );
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, from);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

/** The parsed lines of a piece of the file; cut lines at its edges dropped */
function linesOf(buf: Buffer, cutStart: boolean, cutEnd: boolean): unknown[] {
  const lines = buf.toString("utf8").split("\n");
  if (cutStart) lines.shift();
  if (cutEnd) lines.pop();
  const out: unknown[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (value && typeof value === "object") out.push(value);
    } catch {
      // A torn or foreign line
    }
  }
  return out;
}

/** Its start and end, read once; whole: the two cover all of it */
function readEnds(found: Found): {
  head: unknown[];
  tail: unknown[];
  whole: boolean;
} {
  const whole = found.size <= 2 * READ_BYTES;
  if (whole) {
    const all = linesOf(readAt(found.file, 0, found.size), false, false);
    return { head: all, tail: [], whole };
  }
  return {
    head: linesOf(readAt(found.file, 0, READ_BYTES), false, true),
    tail: linesOf(
      readAt(found.file, found.size - READ_BYTES, READ_BYTES),
      true,
      false
    ),
    whole,
  };
}

type Entry = Record<string, unknown>;

/** A folder Claude recorded: absolute, nothing odd in it */
function cleanCwd(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 4096) return null;
  if (!path.isAbsolute(value) || /[\p{Cc}\p{Cf}]/u.test(value)) return null;
  return value;
}

type Message = { id: string; kind: "user" | "assistant"; text: string };

function messagesOf(entries: unknown[], cwd: string): Message[] {
  const out: Message[] = [];
  for (const entry of entries) {
    for (const item of entryItems(entry, cwd)) {
      if (item.kind === "user" || item.kind === "assistant")
        out.push({ id: item.id, kind: item.kind, text: item.text });
    }
  }
  return out;
}

/** The first thing typed: a prompt before a slash command */
function titleOf(messages: Message[]): string {
  const typed = messages.filter((m) => m.kind === "user");
  const prompt = typed.find((m) => !m.text.trimStart().startsWith("/"));
  return cleanTitle((prompt ?? typed[0])?.text ?? "");
}

function timeOf(entries: unknown[]): number | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const at = (entries[i] as Entry).timestamp;
    const ms = typeof at === "string" ? Date.parse(at) : NaN;
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/** The conversation's own lines are not a side chain (a sub-agent's) */
function isSidechain(entries: unknown[]): boolean {
  const first = entries.find((e) => {
    const type = (e as Entry).type;
    return type === "user" || type === "assistant";
  }) as Entry | undefined;
  return first?.isSidechain === true;
}

export interface Summary {
  cwd: string;
  title: string;
  lastActivity: number;
  messages: number;
  messagesExact: boolean;
}

// The last summaries, by file, size and time: a list opened again reads
// only what changed. On globalThis: one copy for the routes' bundles
const cache = ((
  globalThis as unknown as {
    __agentosOutsideSummaries?: Map<string, Summary | null>;
  }
).__agentosOutsideSummaries ??= new Map());
const CACHE_MAX = 2 * OUTSIDE_CAP;

/** summarize, remembered while the file stays the same */
function summaryOf(found: Found): Summary | null {
  const key = `${found.file}\0${found.size}\0${found.mtime}`;
  if (cache.has(key)) return cache.get(key) ?? null;
  const summary = summarize(found);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, summary);
  return summary;
}

/** What the list says of one transcript; null to leave it out */
export function summarize(found: Found): Summary | null {
  if (found.size === 0) return null;
  let ends: ReturnType<typeof readEnds>;
  try {
    ends = readEnds(found);
  } catch {
    return null;
  }
  const { head, tail, whole } = ends;
  if (isSidechain(head.length ? head : tail)) return null;
  let cwd: string | null = null;
  for (const entry of [...head, ...tail]) {
    cwd = cleanCwd((entry as Entry).cwd);
    if (cwd) break;
  }
  if (!cwd) return null;
  const first = messagesOf(head, cwd);
  const title = titleOf(first);
  if (!title) return null;
  const last = messagesOf(tail, cwd);
  return {
    cwd,
    title,
    lastActivity: timeOf(tail.length ? tail : head) ?? found.mtime,
    messages: first.length + last.length,
    messagesExact: whole,
  };
}

/** The Claude session ids AgentOS sessions hold */
export function ownedIds(): Set<string> {
  const rows = getDb()
    .prepare(
      "SELECT claude_session_id FROM sessions WHERE claude_session_id IS NOT NULL"
    )
    .all() as { claude_session_id: string }[];
  return new Set(rows.map((r) => r.claude_session_id));
}

/** The AgentOS session that holds a conversation, if any */
export function ownerOf(id: string): { id: string; name: string } | null {
  const row = getDb()
    .prepare(
      "SELECT id, name FROM sessions WHERE claude_session_id = ? ORDER BY created_at DESC LIMIT 1"
    )
    .get(id) as { id: string; name: string } | undefined;
  return row ?? null;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * The conversations a running claude has open: Claude Code's own
 * <config>/sessions/<pid>.json, for every config folder, whose process
 * is still alive
 */
export function openIds(): Set<string> {
  const open = new Set<string>();
  for (const config of sessionMetaDirs()) {
    const dir = path.join(config, "sessions");
    let names: string[];
    try {
      names = fs.readdirSync(dir).filter((n) => /^\d+\.json$/.test(n));
    } catch {
      continue;
    }
    for (const name of names.slice(0, 1000)) {
      try {
        const file = path.join(dir, name);
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.size > 64 * 1024) continue;
        const meta = JSON.parse(fs.readFileSync(file, "utf8")) as Entry;
        const pid = Number(meta.pid ?? name.slice(0, -5));
        if (
          typeof meta.sessionId === "string" &&
          Number.isInteger(pid) &&
          pid > 0 &&
          alive(pid)
        )
          open.add(meta.sessionId);
      } catch {
        // Being rewritten, or not Claude's
      }
    }
  }
  return open;
}

const isDir = (dir: string): boolean => {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

/** The conversations on this server no session owns, newest first */
export function listOutsideChats(
  opts: { root?: string; cap?: number } = {}
): OutsideList {
  const root = opts.root ?? projectsRoot();
  const cap = opts.cap ?? OUTSIDE_CAP;
  const owned = ownedIds();
  const { files, complete } = listFiles(root);
  const mine = files
    .filter((f) => !owned.has(f.id))
    .sort((a, b) => b.mtime - a.mtime);
  const capped = !complete || mine.length > cap;
  const open = openIds();
  const projectOf = projectMapper();
  const chats: OutsideChat[] = [];
  const seen = new Set<string>();
  for (const found of mine.slice(0, cap)) {
    // The same id twice (two folder spellings): the newest stands
    if (seen.has(found.id)) continue;
    seen.add(found.id);
    const summary = summaryOf(found);
    if (!summary) continue;
    const project = projectOf(summary.cwd, found.id);
    chats.push({
      claudeSessionId: found.id,
      ...summary,
      size: found.size,
      projectId: project.projectId,
      projectName: project.projectId ? project.name : null,
      folderExists: isDir(summary.cwd),
      openInTerminal: open.has(found.id),
    });
  }
  chats.sort((a, b) => b.lastActivity - a.lastActivity);
  return { chats, capped, cap };
}

/** One conversation as the list would show it, found by its id */
export function outsideChat(
  id: string,
  root: string = projectsRoot()
): { found: Found; summary: Summary } | null {
  const found = findOutsideFile(id, root);
  if (!found) return null;
  const summary = summarize(found);
  return summary ? { found, summary } : null;
}

const previewItem = (m: Message): OutsidePreviewItem => ({
  id: m.id,
  kind: m.kind,
  text:
    m.text.length > PREVIEW_CHARS
      ? `${m.text.slice(0, PREVIEW_CHARS).trimEnd()}…`
      : m.text,
});

/** Its first and last few messages, read only */
export function previewOutsideChat(
  id: string,
  root: string = projectsRoot()
): OutsidePreview | null {
  const one = outsideChat(id, root);
  if (!one) return null;
  const { head, tail } = readEnds(one.found);
  const cwd = one.summary.cwd;
  const first = messagesOf(head, cwd);
  const last = tail.length ? messagesOf(tail, cwd) : first;
  const start = first.slice(0, PREVIEW_COUNT);
  const ids = new Set(start.map((m) => m.id));
  const end = last.slice(-PREVIEW_COUNT).filter((m) => !ids.has(m.id));
  return {
    claudeSessionId: id,
    first: start.map(previewItem),
    last: end.map(previewItem),
  };
}
