/**
 * Labs' Coordinator chats: the plan's file store, for files its workers
 * deliver. A sibling of the command runs' kept files (lib/commands/
 * kept-store.ts), which are tied to a run's id, its machine and its keep
 * list, with the same safety:
 *
 * - Only a regular file inside the worker's own working folder: the path
 *   is resolved against that folder, every link on the way resolved
 *   (realpath) and the result must still be inside it; never inside a .git
 *   folder or AgentOS's own folder; a file linked from elsewhere (a hard
 *   link) isn't taken; at most FILE_MAX bytes.
 * - It is opened without following links and must be the one looked at,
 *   then copied, never moved, to ${AGENT_OS_HOME}/coordinator-files/<plan
 *   id>/<item id>.bin (folders 0700, files 0600).
 * - The owner downloads it with a one-minute single-use ticket, always as
 *   an attachment of one fixed type; only PNG, JPEG, GIF and WebP (by their
 *   bytes) are shown as pictures, and only text in a plain-text name as
 *   text. Copies go after 14 days (the sweep), with their item, and with
 *   the plan. Server only.
 */

import { randomBytes } from "crypto";
import fs from "fs";
import fsp from "fs/promises";
import os from "os";
import path from "path";
import { COORD_REFUSALS, FILE_MAX, type CoordRefusal } from "./types";

const home = () =>
  process.env.AGENT_OS_HOME || path.join(os.homedir(), ".agent-os");

export const filesRoot = () => path.join(home(), "coordinator-files");

const PLAN_ID = /^plan_[0-9a-f]{12}$/;
const KEPT_ID = /^dlv_[0-9a-f]{12}$/;
const NOFOLLOW = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW;
/** Opened without waiting: a FIFO swapped in can't hold the open */
const OPEN_TO_COPY = NOFOLLOW | fs.constants.O_NONBLOCK;
const CHUNK = 1024 * 1024;
const HEAD = 8192;

/** The limits as this side holds them (tests lower them) */
export const fileLimits = { size: FILE_MAX };

function inside(parent: string, child: string): boolean {
  const p = parent.endsWith(path.sep) ? parent : parent + path.sep;
  return child.startsWith(p) && child !== parent;
}

const refusal = (error: string, code: string, status = 400): CoordRefusal => ({
  status,
  code,
  error,
});

export type Found =
  | { ok: true; real: string; rel: string; stat: fs.Stats }
  | { ok: false; refuse: CoordRefusal };

/**
 * The file a worker names, proven inside its working folder: `cwd` is the
 * folder the worker chat was started in, `wanted` the path it sent
 * (relative to that folder, or absolute)
 */
export async function findWorkerFile(
  cwd: string,
  wanted: string
): Promise<Found> {
  const outside = (): Found => ({
    ok: false,
    refuse: refusal(COORD_REFUSALS.fileOutside, "file_outside", 403),
  });
  const missing = (): Found => ({
    ok: false,
    refuse: refusal(COORD_REFUSALS.fileMissing, "file_missing", 404),
  });
  let root: string;
  try {
    root = await fsp.realpath(cwd.replace(/^~(?=$|\/)/, os.homedir()));
  } catch {
    return outside();
  }
  // A folder this wide would let anything out
  const homeReal = await fsp.realpath(os.homedir()).catch(() => os.homedir());
  const ownReal = await fsp.realpath(home()).catch(() => home());
  if (
    root === path.parse(root).root ||
    root === homeReal ||
    root === ownReal ||
    inside(root, ownReal)
  )
    return outside();
  const asked = path.resolve(root, wanted.replace(/^~(?=$|\/)/, os.homedir()));
  if (!inside(root, asked)) return outside();
  let real: string;
  try {
    real = await fsp.realpath(asked);
  } catch {
    return missing();
  }
  // A link inside that leads out, or into AgentOS's own folder. A worker's
  // own worktree lives under AgentOS's worktrees folder, and that part is
  // the worker's to deliver from
  const wtReal = await fsp
    .realpath(path.join(ownReal, "worktrees"))
    .catch(() => path.join(ownReal, "worktrees"));
  const inWorktrees = inside(wtReal, root) && inside(wtReal, real);
  if (
    !inside(root, real) ||
    real === ownReal ||
    (inside(ownReal, real) && !inWorktrees)
  )
    return outside();
  const rel = path.relative(root, real);
  if (rel.split(path.sep).some((p) => p === ".git")) return outside();
  let stat: fs.Stats;
  try {
    stat = await fsp.lstat(real);
  } catch {
    return missing();
  }
  if (!stat.isFile()) return missing();
  if (stat.nlink > 1) return outside();
  if (stat.size > fileLimits.size)
    return {
      ok: false,
      refuse: refusal(COORD_REFUSALS.fileTooBig, "file_too_big", 413),
    };
  return { ok: true, real, rel, stat };
}

// ---- what a file is shown as ----

const TEXT_NAMES = new Set([
  "txt",
  "md",
  "markdown",
  "log",
  "json",
  "jsonl",
  "csv",
  "tsv",
  "yml",
  "yaml",
  "toml",
  "ini",
  "xml",
  "html",
  "css",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "py",
  "rb",
  "sh",
  "swift",
  "kt",
  "go",
  "rs",
  "java",
  "c",
  "h",
  "cpp",
  "m",
  "sql",
  "diff",
  "patch",
]);

const startsWith = (head: Buffer, bytes: number[], at = 0) =>
  head.length >= at + bytes.length && bytes.every((b, i) => head[at + i] === b);

/**
 * The type a delivered file is kept as, from its bytes: four picture
 * types, plain text (a text name, valid UTF-8, no NUL), else
 * application/octet-stream. Never SVG or HTML as anything that runs
 */
export function sniffType(name: string, head: Buffer): string {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return "image/png";
  if (startsWith(head, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (
    startsWith(head, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    startsWith(head, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  )
    return "image/gif";
  if (
    startsWith(head, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(head, [0x57, 0x45, 0x42, 0x50], 8)
  )
    return "image/webp";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (TEXT_NAMES.has(ext) && !head.includes(0)) {
    // A cut at the end of the head can split one character
    const body = head.length === HEAD ? head.subarray(0, HEAD - 4) : head;
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(body);
      return "text/plain";
    } catch {
      // Not text
    }
  }
  return "application/octet-stream";
}

// ---- the store ----

function planDir(planId: string): string {
  if (!PLAN_ID.test(planId)) throw new Error("Not a plan");
  return path.join(filesRoot(), planId);
}

/** The plan's folder, proven a real folder inside the root; null if none */
async function safePlanDir(planId: string): Promise<string | null> {
  if (!PLAN_ID.test(planId)) return null;
  try {
    const dir = planDir(planId);
    const st = await fsp.lstat(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return null;
    const root = await fsp.realpath(filesRoot());
    const real = await fsp.realpath(dir);
    return path.dirname(real) === root ? real : null;
  } catch {
    return null;
  }
}

export type Copied =
  | { ok: true; size: number; type: string }
  | { ok: false; refuse: CoordRefusal };

/**
 * Copies a found file into the plan's store as <keptId>.bin, exactly as
 * big as it was when it was opened
 */
export async function copyIn(
  found: { real: string; stat: fs.Stats },
  planId: string,
  keptId: string
): Promise<Copied> {
  if (!KEPT_ID.test(keptId)) throw new Error("Not an item");
  const outside: Copied = {
    ok: false,
    refuse: refusal(COORD_REFUSALS.fileOutside, "file_outside", 403),
  };
  await fsp.mkdir(filesRoot(), { recursive: true, mode: 0o700 });
  await fsp.mkdir(planDir(planId), { recursive: true, mode: 0o700 });
  const dir = await safePlanDir(planId);
  if (!dir) throw new Error("The plan's file store isn't a folder");
  let handle: fsp.FileHandle;
  try {
    handle = await fsp.open(found.real, OPEN_TO_COPY);
  } catch {
    return outside;
  }
  const tmp = path.join(dir, `${keptId}.bin.tmp`);
  try {
    const st = await handle.stat();
    // The one that was looked at: not swapped for another meanwhile
    if (
      !st.isFile() ||
      st.ino !== found.stat.ino ||
      st.dev !== found.stat.dev ||
      st.nlink > 1
    )
      return outside;
    if (st.size > fileLimits.size)
      return {
        ok: false,
        refuse: refusal(COORD_REFUSALS.fileTooBig, "file_too_big", 413),
      };
    const target = await fsp.open(tmp, "wx", 0o600);
    let copied = 0;
    let head = Buffer.alloc(0);
    try {
      const buf = Buffer.alloc(CHUNK);
      while (copied < st.size) {
        const want = Math.min(buf.length, st.size - copied);
        const { bytesRead } = await handle.read(buf, 0, want, copied);
        if (bytesRead === 0) break;
        const piece = buf.subarray(0, bytesRead);
        if (head.length < HEAD)
          head = Buffer.concat([head, piece.subarray(0, HEAD - head.length)]);
        await target.write(piece);
        copied += bytesRead;
      }
    } finally {
      await target.close();
    }
    await fsp.rename(tmp, path.join(dir, `${keptId}.bin`));
    return {
      ok: true,
      size: copied,
      type: sniffType(path.basename(found.real), head),
    };
  } catch (error) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw error;
  } finally {
    await handle.close();
  }
}

/** A kept copy's bytes (at most `max`), read only from inside the store */
export async function readCopy(
  planId: string,
  keptId: string,
  max = fileLimits.size
): Promise<Buffer | null> {
  if (!KEPT_ID.test(keptId)) return null;
  const dir = await safePlanDir(planId);
  if (!dir) return null;
  let handle: fsp.FileHandle;
  try {
    handle = await fsp.open(path.join(dir, `${keptId}.bin`), NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) return null;
    const want = Math.min(st.size, max);
    const bytes = Buffer.alloc(want);
    let at = 0;
    while (at < want) {
      const { bytesRead } = await handle.read(bytes, at, want - at, at);
      if (bytesRead === 0) break;
      at += bytesRead;
    }
    return bytes.subarray(0, at);
  } finally {
    await handle.close();
  }
}

/**
 * Whether a kept copy is there: a regular file (not a link) in the plan's
 * own folder of the store, itself a real folder inside it. Only names that
 * are a plan's and an item's id are looked at, so nothing can name a path
 * out of the store
 */
export async function copyPresent(
  planId: string,
  keptId: string
): Promise<boolean> {
  if (!KEPT_ID.test(keptId)) return false;
  const dir = await safePlanDir(planId);
  if (!dir) return false;
  try {
    const st = await fsp.lstat(path.join(dir, `${keptId}.bin`));
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Removes kept copies; a link in a copy's place is only unlinked */
export async function removeCopies(
  refs: readonly { planId: string; keptId: string }[]
): Promise<void> {
  for (const { planId, keptId } of refs) {
    if (!KEPT_ID.test(keptId)) continue;
    const dir = await safePlanDir(planId);
    if (!dir) continue;
    await fsp.rm(path.join(dir, `${keptId}.bin`), { force: true });
  }
}

/** Removes a plan's whole store */
export async function removePlanFiles(planId: string): Promise<void> {
  if (!PLAN_ID.test(planId)) return;
  const dir = planDir(planId);
  const st = await fsp.lstat(dir).catch(() => null);
  if (!st) return;
  if (st.isSymbolicLink() || !st.isDirectory()) {
    await fsp.unlink(dir).catch(() => {});
    return;
  }
  const real = await safePlanDir(planId);
  if (real) await fsp.rm(real, { recursive: true, force: true });
}

/** Stores of plans that no longer exist go (a delete cut short) */
export async function sweepOrphans(
  exists: (planId: string) => boolean
): Promise<number> {
  let names: string[];
  try {
    names = await fsp.readdir(filesRoot());
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!PLAN_ID.test(name) || exists(name)) continue;
    await removePlanFiles(name);
    removed++;
  }
  return removed;
}

// ---- download tickets ----

const TICKET = /^[A-Za-z0-9_-]{43}$/;
const TICKET_MS = 60_000;
const TICKETS_MAX = 20;

interface Ticket {
  planId: string;
  itemId: string;
  exp: number;
}

const shared = globalThis as typeof globalThis & {
  __agentosCoordTickets?: Map<string, Ticket>;
};
const tickets = () => (shared.__agentosCoordTickets ??= new Map());

/** A ticket for one download of one version, good for a minute */
export function fileTicket(
  planId: string,
  itemId: string,
  now = Date.now()
): string {
  const map = tickets();
  for (const [k, t] of map) if (t.exp <= now) map.delete(k);
  while (map.size >= TICKETS_MAX) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  const ticket = randomBytes(32).toString("base64url");
  map.set(ticket, { planId, itemId, exp: now + TICKET_MS });
  return ticket;
}

/** Takes a ticket: once, for that version, within its minute */
export function takeFileTicket(
  ticket: string,
  planId: string,
  itemId: string,
  now = Date.now()
): boolean {
  if (!TICKET.test(ticket)) return false;
  const map = tickets();
  const t = map.get(ticket);
  if (!t) return false;
  map.delete(ticket);
  return t.exp > now && t.planId === planId && t.itemId === itemId;
}
