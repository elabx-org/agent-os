/**
 * Kept files on the machine that ran the command (a linked machine, or this
 * server for its own runs): when a run ends, however it ends, what exists
 * of its keep list is copied aside, never moved, within firm limits, and
 * kept for 14 days. ${AGENT_OS_HOME}/kept/<cmd id>/ (0700) holds <n>.bin
 * (0600: a file, or a folder packed with the system tar from a list this
 * side walked itself) and manifest.json, which is the truth for the routes
 * and the sweep, so it outlives the run's row.
 *
 * Symbolic links are never followed: any link on the way to a kept path
 * refuses it, a file is opened with O_NOFOLLOW and must be the one that
 * was looked at, a folder's links are archived as links. A file linked
 * from elsewhere (a hard link) isn't kept. Server only.
 */

import { spawn } from "child_process";
import { createHash } from "crypto";
import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { freeBytes } from "../backup/store";
import { MIN_FREE, workDir } from "../jobs/runner";
import { parseJson, updateJob, type JobRow } from "../jobs/store";
import { agentosHome, runPaths } from "./exec";
import {
  KEEP_DEPTH_MAX,
  KEEP_FILES_MAX,
  KEEP_ITEM_MAX,
  KEEP_MACHINE_MAX,
  KEPT_ITEMS_MAX,
  KEEP_MS,
  KEEP_PACK_MS,
  KEEP_RUN_MAX,
  KEEP_CHUNK,
  isKeptFile,
  parseKeep,
  type KeepWhy,
  type KeptFile,
  type KeptItem,
  type KeptRecord,
} from "./keep";
import { CMD_ID } from "./types";

export const keptRoot = () => path.join(agentosHome(), "kept");

/** The limits as this side holds them (tests lower them; nothing else changes them) */
export const keepLimits = {
  item: KEEP_ITEM_MAX,
  run: KEEP_RUN_MAX,
  machine: KEEP_MACHINE_MAX,
  files: KEEP_FILES_MAX,
  depth: KEEP_DEPTH_MAX,
};

/** A run's kept folder; throws for anything but a command run's id */
export function keptDir(id: string): string {
  if (!CMD_ID.test(id)) throw new Error("Not a command run");
  return path.join(keptRoot(), id);
}

export interface KeptManifest {
  v: 1;
  id: string;
  endedAt: number;
  expiresAt: number;
  items: KeptItem[];
  /** Bytes of all its .bin files */
  total: number;
}

const DAY = 24 * 60 * 60 * 1000;
const NOFOLLOW = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW;
/**
 * A file to keep is opened without waiting: one swapped for a FIFO after it
 * was looked at would otherwise hold the open (and a thread) until a writer
 * came. What was opened is then checked on its descriptor
 */
const OPEN_TO_KEEP = NOFOLLOW | fs.constants.O_NONBLOCK;
const STDERR_MAX = 4096;

// The only place a tar comes from: never one in the run's own folder
const PATH_DIRS = ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"];

function inside(parent: string, child: string): boolean {
  const p = parent.endsWith(path.sep) ? parent : parent + path.sep;
  return child.startsWith(p) && child !== parent;
}

/** A run's manifest, read only from inside the kept root; null when there isn't one */
export async function readManifest(id: string): Promise<KeptManifest | null> {
  const dir = await safeDir(id);
  if (!dir) return null;
  let text: string;
  try {
    const handle = await fsp.open(path.join(dir, "manifest.json"), NOFOLLOW);
    try {
      text = await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
  try {
    const m = JSON.parse(text) as KeptManifest;
    return m && m.v === 1 && m.id === id && Array.isArray(m.items) ? m : null;
  } catch {
    return null;
  }
}

/** The run's kept folder, proven to be a real folder inside the kept root */
async function safeDir(id: string): Promise<string | null> {
  if (!CMD_ID.test(id)) return null;
  const dir = keptDir(id);
  try {
    const st = await fsp.lstat(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return null;
    const root = await fsp.realpath(keptRoot());
    const real = await fsp.realpath(dir);
    return inside(root, real) && path.dirname(real) === root ? real : null;
  } catch {
    return null;
  }
}

/** All bytes kept on this machine, from the manifests */
export async function keptTotal(except?: string): Promise<number> {
  let names: string[];
  try {
    names = await fsp.readdir(keptRoot());
  } catch {
    return 0;
  }
  let total = 0;
  for (const name of names) {
    if (!CMD_ID.test(name) || name === except) continue;
    const m = await readManifest(name);
    if (m && Number.isFinite(m.total)) total += m.total;
  }
  return total;
}

type Look =
  | { ok: true; full: string; kind: "file" | "folder"; stat: fs.Stats }
  | { ok: false; why: KeepWhy };

/**
 * Finds one path inside the run's folder, segment by segment, with lstat:
 * a link anywhere on the way refuses it
 */
async function look(root: string, keepPath: string): Promise<Look> {
  const parts = keepPath.split("/").filter((p) => p && p !== ".");
  if (!parts.length || parts.some((p) => p === ".." || p === ".git")) {
    return { ok: false, why: "missing" };
  }
  let at = root;
  for (let k = 0; k < parts.length; k++) {
    at = path.join(at, parts[k]);
    if (!inside(root, at)) return { ok: false, why: "missing" };
    let st: fs.Stats;
    try {
      st = await fsp.lstat(at);
    } catch {
      return { ok: false, why: "missing" };
    }
    if (st.isSymbolicLink()) return { ok: false, why: "link" };
    if (k < parts.length - 1) {
      if (!st.isDirectory()) return { ok: false, why: "missing" };
      continue;
    }
    if (st.isFile()) return { ok: true, full: at, kind: "file", stat: st };
    if (st.isDirectory())
      return { ok: true, full: at, kind: "folder", stat: st };
    return { ok: false, why: "not_file" };
  }
  return { ok: false, why: "missing" };
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  const handle = await fsp.open(file, NOFOLLOW);
  try {
    const buf = Buffer.alloc(KEEP_CHUNK);
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

type Kept =
  | {
      ok: true;
      size: number;
      sha256: string;
      changed: boolean;
      leftOut?: number;
    }
  | { ok: false; why: KeepWhy };

/** One file, copied exactly as big as it was when it was opened */
export async function keepFile(
  found: { full: string; stat: fs.Stats },
  out: string,
  room: number
): Promise<Kept> {
  if (found.stat.nlink > 1) return { ok: false, why: "hardlink" };
  let handle: fsp.FileHandle;
  try {
    handle = await fsp.open(found.full, OPEN_TO_KEEP);
  } catch (error) {
    return {
      ok: false,
      why:
        (error as NodeJS.ErrnoException).code === "ELOOP" ? "link" : "missing",
    };
  }
  try {
    const st = await handle.stat();
    // The one that was looked at: not swapped for another meanwhile
    if (
      !st.isFile() ||
      st.ino !== found.stat.ino ||
      st.dev !== found.stat.dev
    ) {
      return { ok: false, why: "link" };
    }
    if (st.nlink > 1) return { ok: false, why: "hardlink" };
    if (st.size > keepLimits.item) return { ok: false, why: "too_big" };
    if (st.size > room) return { ok: false, why: "run_full" };
    const hash = createHash("sha256");
    const target = await fsp.open(out, "wx", 0o600);
    let copied = 0;
    try {
      const buf = Buffer.alloc(KEEP_CHUNK);
      while (copied < st.size) {
        const want = Math.min(buf.length, st.size - copied);
        const { bytesRead } = await handle.read(buf, 0, want, copied);
        if (bytesRead === 0) break;
        const piece = buf.subarray(0, bytesRead);
        hash.update(piece);
        await target.write(piece);
        copied += bytesRead;
      }
    } finally {
      await target.close();
    }
    const after = await handle.stat();
    const changed =
      copied !== st.size ||
      after.size !== st.size ||
      after.mtimeMs !== st.mtimeMs;
    return { ok: true, size: copied, sha256: hash.digest("hex"), changed };
  } finally {
    await handle.close();
  }
}

/**
 * A folder: walked lazily (never one whole read of a huge folder), each
 * entry looked at with lstat, then packed by the system tar from that list
 * alone (no recursion, no links followed)
 */
async function keepFolder(
  root: string,
  keepPath: string,
  found: { full: string },
  base: string,
  room: number
): Promise<Kept> {
  const entries: string[] = [`./${keepPath}`];
  let count = 0;
  let bytes = 0;
  let leftOut = 0;
  const walk = async (
    dir: string,
    rel: string,
    depth: number
  ): Promise<KeepWhy | null> => {
    if (depth > keepLimits.depth) return "too_deep";
    let handle: fs.Dir;
    try {
      handle = await fsp.opendir(dir);
    } catch {
      return "failed";
    }
    try {
      for await (const entry of handle) {
        if (++count > keepLimits.files) return "too_many";
        const full = path.join(dir, entry.name);
        const relPath = `${rel}/${entry.name}`;
        let st: fs.Stats;
        try {
          st = await fsp.lstat(full);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) {
          entries.push(`./${relPath}`);
        } else if (st.isDirectory()) {
          entries.push(`./${relPath}`);
          const why = await walk(full, relPath, depth + 1);
          if (why) return why;
        } else if (st.isFile()) {
          if (st.nlink > 1) {
            leftOut++;
            continue;
          }
          bytes += st.size;
          if (bytes > keepLimits.item) return "too_big";
          entries.push(`./${relPath}`);
        } else {
          leftOut++;
        }
      }
    } finally {
      await handle.close().catch(() => {});
    }
    return null;
  };
  const why = await walk(found.full, keepPath, 1);
  if (why) return { ok: false, why };
  if (bytes > room) return { ok: false, why: "run_full" };
  const list = `${base}.list`;
  const tmp = `${base}.bin.tmp`;
  await fsp.writeFile(list, entries.join("\0") + "\0", {
    mode: 0o600,
    flag: "wx",
  });
  try {
    const result = await tar(root, list, tmp);
    if (!result.ok) {
      await fsp.rm(tmp, { force: true });
      return { ok: false, why: result.why };
    }
    const st = await fsp.lstat(tmp);
    if (st.size > room) {
      await fsp.rm(tmp, { force: true });
      return { ok: false, why: "run_full" };
    }
    return {
      ok: true,
      size: st.size,
      sha256: await hashFile(tmp),
      changed: result.changed,
      ...(leftOut > 0 ? { leftOut } : {}),
    };
  } finally {
    await fsp.rm(list, { force: true });
  }
}

/** The system tar packs the list it is given; watched for size and time */
function tar(
  cwd: string,
  list: string,
  out: string
): Promise<{ ok: true; changed: boolean } | { ok: false; why: KeepWhy }> {
  return new Promise((resolve) => {
    const env: Record<string, string> = {
      PATH: PATH_DIRS.join(":"),
      COPYFILE_DISABLE: "1",
    };
    for (const name of ["HOME", "LANG"]) {
      const value = process.env[name];
      if (value) env[name] = value;
    }
    const child = spawn(
      "tar",
      ["-c", "-z", "-f", out, "--no-recursion", "--null", "-T", list],
      {
        cwd,
        env: env as NodeJS.ProcessEnv,
        stdio: ["ignore", "ignore", "pipe"],
      }
    );
    let stderr = "";
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < STDERR_MAX) stderr += d.toString("utf8");
    });
    let why: KeepWhy | null = null;
    const started = Date.now();
    const watch = setInterval(() => {
      if (Date.now() - started > KEEP_PACK_MS) why = "slow";
      else {
        try {
          if (fs.statSync(out).size > keepLimits.item) why = "too_big";
        } catch {
          // Not made yet
        }
      }
      if (why) child.kill("SIGKILL");
    }, 1000);
    watch.unref();
    child.on("error", () => {
      clearInterval(watch);
      resolve({ ok: false, why: "failed" });
    });
    child.on("close", (code) => {
      clearInterval(watch);
      if (why) return resolve({ ok: false, why });
      if (code === 0) return resolve({ ok: true, changed: false });
      // GNU tar: 1 with "changed as we read it" is a file that changed
      // while it was packed; anything else (bsdtar says 1 for any error) failed
      if (code === 1 && /changed as we read|file shrank/i.test(stderr))
        return resolve({ ok: true, changed: true });
      if (stderr) console.error("[kept] tar:", stderr.slice(0, 500));
      resolve({ ok: false, why: "failed" });
    });
  });
}

const misses = (paths: string[], why: KeepWhy): KeptItem[] =>
  paths.map((p) => ({ path: p, why }));

/** The run's folder, as its wrapper's spec names it, proven inside the work folders */
/** A run's copy of the code, from its spec: only inside the work folder */
export async function runFolder(id: string): Promise<string | null> {
  try {
    const spec = parseJson<{ cwd?: unknown }>(
      await fsp.readFile(runPaths(id).spec, "utf8")
    );
    if (typeof spec?.cwd !== "string") return null;
    const root = await fsp.realpath(workDir());
    const real = await fsp.realpath(spec.cwd);
    return inside(root, real) ? real : null;
  } catch {
    return null;
  }
}

/** What is recorded on its row */
function record(row: Pick<JobRow, "id" | "role">, kept: KeptRecord): void {
  updateJob(row.id, row.role, { kept: JSON.stringify(kept) });
}

/**
 * Sets aside what exists of a run's keep list, once it is over. Always
 * records what happened on the row, so it is never tried again
 */
const queue = globalThis as { __agentosKeepQueue?: Promise<unknown> };

function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const before = queue.__agentosKeepQueue ?? Promise.resolve();
  const next = before.then(work, work);
  queue.__agentosKeepQueue = next.catch(() => {});
  return next;
}

export async function keepAfterEnd(
  row: JobRow,
  now = Date.now()
): Promise<KeptRecord> {
  const asked = parseKeep(row.keep).slice(0, KEPT_ITEMS_MAX);
  const endedAt = row.ended_at ?? now;
  if (!asked.length) {
    const none: KeptRecord = { state: "none", items: [], expiresAt: null };
    record(row, none);
    return none;
  }
  if (!row.started_at) {
    const never: KeptRecord = {
      state: "done",
      items: misses(asked, "never_ran"),
      expiresAt: null,
    };
    record(row, never);
    return never;
  }
  let result: KeptRecord;
  try {
    // One at a time in this process: each sees what the one before it kept,
    // so two runs ending together can't both fill the machine's room
    result = await oneAtATime(() => keepNow(row.id, asked, endedAt));
  } catch (error) {
    console.error("[kept]", row.id, error);
    await fsp
      .rm(keptDir(row.id), { recursive: true, force: true })
      .catch(() => {});
    result = { state: "done", items: misses(asked, "failed"), expiresAt: null };
  }
  record(row, result);
  return result;
}

async function keepNow(
  id: string,
  asked: string[],
  endedAt: number
): Promise<KeptRecord> {
  const expiresAt = endedAt + KEEP_MS;
  const root = await runFolder(id);
  if (!root) {
    return { state: "done", items: misses(asked, "missing"), expiresAt: null };
  }
  const free = await freeBytes().catch(() => Infinity);
  if (free < MIN_FREE) {
    return { state: "done", items: misses(asked, "disk"), expiresAt: null };
  }
  const machine = await keptTotal(id);
  if (machine >= keepLimits.machine) {
    return {
      state: "done",
      items: misses(asked, "machine_full"),
      expiresAt: null,
    };
  }
  // A fresh folder: whatever a cut-off try left goes first
  await fsp.mkdir(keptRoot(), { recursive: true, mode: 0o700 });
  const dir = keptDir(id);
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { mode: 0o700 });
  const items: KeptItem[] = [];
  let total = 0;
  for (let n = 0; n < asked.length; n++) {
    const keepPath = asked[n];
    const found = await look(root, keepPath);
    if (!found.ok) {
      items.push({ path: keepPath, why: found.why });
      continue;
    }
    const room = Math.min(
      keepLimits.run - total,
      keepLimits.machine - machine - total
    );
    if (room <= 0) {
      items.push({
        path: keepPath,
        why:
          keepLimits.machine - machine - total <= 0
            ? "machine_full"
            : "run_full",
      });
      continue;
    }
    const base = path.join(dir, String(n));
    const tmp = `${base}.bin.tmp`;
    let kept: Kept;
    if (found.kind === "file") {
      kept = await keepFile(found, tmp, room).catch(() => ({
        ok: false as const,
        why: "failed" as const,
      }));
    } else {
      kept = await keepFolder(root, keepPath, found, base, room).catch(() => ({
        ok: false as const,
        why: "failed" as const,
      }));
    }
    if (!kept.ok) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      // Over the room left: say which limit it was
      const why =
        kept.why === "run_full" &&
        keepLimits.machine - machine - total < keepLimits.run - total
          ? "machine_full"
          : kept.why;
      items.push({ path: keepPath, why });
      continue;
    }
    await fsp.rename(tmp, `${base}.bin`);
    total += kept.size;
    const item: KeptFile = {
      n,
      path: keepPath,
      kind: found.kind,
      size: kept.size,
      sha256: kept.sha256,
      ...(kept.changed ? { changed: true } : {}),
      ...(kept.leftOut ? { leftOut: kept.leftOut } : {}),
    };
    items.push(item);
  }
  if (!items.some(isKeptFile)) {
    await fsp.rm(dir, { recursive: true, force: true });
    return { state: "done", items, expiresAt: null };
  }
  const manifest: KeptManifest = { v: 1, id, endedAt, expiresAt, items, total };
  const tmp = path.join(dir, "manifest.json.tmp");
  await fsp.writeFile(tmp, JSON.stringify(manifest), {
    mode: 0o600,
    flag: "wx",
  });
  await fsp.rename(tmp, path.join(dir, "manifest.json"));
  return { state: "done", items, expiresAt };
}

export type KeptRange =
  | { ok: true; bytes: Buffer; size: number }
  | { ok: false; status: 404 | 409 | 410 | 416 };

/** Bytes [from, from + max) of kept file n, read only from inside the kept root */
export async function readKeptRange(
  id: string,
  n: number,
  from: number,
  max: number,
  now = Date.now()
): Promise<KeptRange> {
  if (
    !CMD_ID.test(id) ||
    !Number.isInteger(n) ||
    n < 0 ||
    n >= KEPT_ITEMS_MAX
  ) {
    return { ok: false, status: 404 };
  }
  const manifest = await readManifest(id);
  if (!manifest) return { ok: false, status: 404 };
  if (manifest.expiresAt <= now) return { ok: false, status: 410 };
  const item = manifest.items.find((i) => isKeptFile(i) && i.n === n) as
    | KeptFile
    | undefined;
  if (!item) return { ok: false, status: 404 };
  const dir = await safeDir(id);
  if (!dir) return { ok: false, status: 404 };
  let handle: fsp.FileHandle;
  try {
    handle = await fsp.open(path.join(dir, `${n}.bin`), NOFOLLOW);
  } catch {
    return { ok: false, status: 404 };
  }
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size !== item.size)
      return { ok: false, status: 409 };
    if (from > st.size) return { ok: false, status: 416 };
    const want = Math.min(max, KEEP_CHUNK, st.size - from);
    if (want <= 0) return { ok: true, bytes: Buffer.alloc(0), size: st.size };
    const bytes = Buffer.alloc(want);
    const { bytesRead } = await handle.read(bytes, 0, want, from);
    return { ok: true, bytes: bytes.subarray(0, bytesRead), size: st.size };
  } finally {
    await handle.close();
  }
}

/**
 * Removes a run's kept files now; the same when there are none. Only a real
 * folder inside the kept root goes; a link in its place is only unlinked
 */
export async function removeKept(id: string): Promise<boolean> {
  if (!CMD_ID.test(id)) return false;
  const dir = keptDir(id);
  let st: fs.Stats;
  try {
    st = await fsp.lstat(dir);
  } catch {
    return true;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    await fsp.unlink(dir).catch(() => {});
    return true;
  }
  const real = await safeDir(id);
  if (!real) return false;
  await fsp.rm(real, { recursive: true, force: true });
  return true;
}

/** Kept folders past their time go; one with no readable manifest after a day */
export async function sweepKept(
  now = Date.now(),
  busy: (id: string) => boolean = () => false
): Promise<number> {
  let names: string[];
  try {
    names = await fsp.readdir(keptRoot());
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!CMD_ID.test(name) || busy(name)) continue;
    const manifest = await readManifest(name);
    let old = false;
    if (manifest) old = manifest.expiresAt <= now;
    else {
      const st = await fsp.lstat(keptDir(name)).catch(() => null);
      old = !st || now - st.mtimeMs > DAY;
    }
    if (old && (await removeKept(name))) removed++;
  }
  return removed;
}
