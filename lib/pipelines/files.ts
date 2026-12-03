/**
 * Pipeline files in a code folder (.agent-os/pipelines/<slug>.json), read
 * and written without ever following a link out of it: the folder's real
 * path is fixed first, .agent-os and pipelines must be real folders (not
 * links), a file is opened with O_NOFOLLOW and must be a regular file of at
 * most FILE_MAX bytes, and a write goes to a new temporary file renamed
 * into place once the file there is still the one the caller saw. A file
 * name is always built here from a slug, never taken from input as a path.
 * Server only.
 */

import { createHash, randomBytes } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { agentosHome } from "../commands/exec";
import {
  DIR_SCAN_MAX,
  FILE_MAX,
  PIPELINE_REFUSALS as R,
  PIPELINES_MAX,
  SLUG,
} from "./types";

export const sha256Hex = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");

export type FolderState = "ok" | "missing" | "refused";

const FILE_NAME = /^([a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?)\.json$/;

const real = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

const inside = (child: string, parent: string) =>
  child === parent ||
  child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

/**
 * The folder's real path, or why it can't hold pipelines: missing when it
 * isn't a folder here; refused for the home folder, "/", and anything that
 * is or holds AgentOS's own folder
 */
export function pipelineFolderCheck(
  folder: string | null | undefined
): { state: "ok"; root: string } | { state: "missing" | "refused" } {
  if (!folder) return { state: "missing" };
  let root: string;
  try {
    root = fs.realpathSync(folder);
    if (!fs.statSync(root).isDirectory()) return { state: "missing" };
  } catch {
    return { state: "missing" };
  }
  const home = real(process.env.HOME || os.homedir());
  const aos = real(agentosHome());
  if (root === path.parse(root).root || root === home)
    return { state: "refused" };
  const dot = real(path.join(root, ".agent-os"));
  if (inside(aos, dot) || inside(root, aos)) return { state: "refused" };
  return { state: "ok", root };
}

export interface FileRead {
  slug: string;
  /** The text, when it could be read as UTF-8 */
  text: string | null;
  /** sha256 of the exact bytes ("" when none could be read) */
  hash: string;
  size: number;
  /** Why it can't be used; null when it was read */
  error: string | null;
}

/** A real folder, not a link; null when it isn't there */
function realDir(p: string): "dir" | "missing" | "bad" {
  try {
    const st = fs.lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink() ? "dir" : "bad";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? "missing"
      : "bad";
  }
}

/** The pipelines folder, if it is there and real */
function pipelinesDir(root: string): string | null {
  const dot = path.join(root, ".agent-os");
  if (realDir(dot) !== "dir") return null;
  const dir = path.join(dot, "pipelines");
  return realDir(dir) === "dir" ? dir : null;
}

const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const NONBLOCK = fs.constants.O_NONBLOCK ?? 0;

/** One file, read safely; null when there is none by that name */
function readAt(dir: string, slug: string): FileRead | null {
  const file = path.join(dir, `${slug}.json`);
  const unreadable = (size = 0): FileRead => ({
    slug,
    text: null,
    hash: "",
    size,
    error: R.unreadable,
  });
  let fd: number;
  try {
    // Non-blocking: a pipe by that name is refused, not waited on
    fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW | NONBLOCK);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? null
      : unreadable();
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return unreadable();
    if (st.size > FILE_MAX) return { ...unreadable(st.size), error: R.too_big };
    const buf = Buffer.alloc(FILE_MAX + 1);
    let got = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, got, buf.length - got, got);
      if (n <= 0) break;
      got += n;
      if (got >= buf.length) break;
    }
    if (got > FILE_MAX) return { ...unreadable(got), error: R.too_big };
    const bytes = buf.subarray(0, got);
    const hash = sha256Hex(bytes);
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return { slug, text: null, hash, size: got, error: R.unreadable };
    }
    return { slug, text, hash, size: got, error: null };
  } catch {
    return unreadable();
  } finally {
    fs.closeSync(fd);
  }
}

export interface FileList {
  folder: FolderState;
  files: FileRead[];
  /** More pipeline files than PIPELINES_MAX */
  more: boolean;
  /** Every slug seen (for a new file's name) */
  slugs: string[];
}

/** A folder's pipeline files, sorted by name: at most 20, from at most 200 entries */
export function listFiles(folder: string | null | undefined): FileList {
  const check = pipelineFolderCheck(folder);
  if (check.state !== "ok")
    return { folder: check.state, files: [], more: false, slugs: [] };
  const dir = pipelinesDir(check.root);
  if (!dir) return { folder: "ok", files: [], more: false, slugs: [] };
  const slugs: string[] = [];
  let handle: fs.Dir | null = null;
  try {
    handle = fs.opendirSync(dir);
    for (let seen = 0; seen < DIR_SCAN_MAX; seen++) {
      const entry = handle.readSync();
      if (!entry) break;
      const m = FILE_NAME.exec(entry.name);
      if (m) slugs.push(m[1]);
    }
  } catch {
    // An unreadable folder lists nothing
  } finally {
    handle?.closeSync();
  }
  slugs.sort();
  const files: FileRead[] = [];
  for (const slug of slugs.slice(0, PIPELINES_MAX)) {
    const read = readAt(dir, slug);
    if (read) files.push(read);
  }
  return { folder: "ok", files, more: slugs.length > PIPELINES_MAX, slugs };
}

/** One pipeline file */
export function readOne(
  folder: string | null | undefined,
  slug: string
): { folder: FolderState; file: FileRead | null } {
  if (!SLUG.test(slug)) return { folder: "ok", file: null };
  const check = pipelineFolderCheck(folder);
  if (check.state !== "ok") return { folder: check.state, file: null };
  const dir = pipelinesDir(check.root);
  return { folder: "ok", file: dir ? readAt(dir, slug) : null };
}

export type WriteResult =
  | { ok: true; hash: string }
  | { ok: false; conflict: "changed" | "taken" }
  | { ok: false; refused: string };

/** Makes .agent-os and pipelines one level at a time, each a real folder */
function ensureDir(root: string): string | null {
  let at = root;
  for (const part of [".agent-os", "pipelines"]) {
    at = path.join(at, part);
    let kind = realDir(at);
    if (kind === "missing") {
      try {
        fs.mkdirSync(at, { mode: 0o755 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") return null;
      }
      kind = realDir(at);
    }
    if (kind !== "dir") return null;
  }
  return at;
}

const PROC_FD = "/proc/self/fd";
const O_DIRECTORY = fs.constants.O_DIRECTORY ?? 0;
/** Linux: a held folder can be named by its descriptor, whatever its path becomes */
const procFd = ((): boolean => {
  try {
    return (
      O_DIRECTORY !== 0 && NOFOLLOW !== 0 && fs.statSync(PROC_FD).isDirectory()
    );
  } catch {
    return false;
  }
})();

/** The pipelines folder, held for one write */
interface Held {
  /** A path that names the held folder itself, not whatever is at its path now */
  dir: string;
  /** Where the folder is now, or null when it can't be told */
  whereNow: () => string | null;
  close: () => void;
}

const openDir = (p: string) =>
  fs.openSync(p, fs.constants.O_RDONLY | O_DIRECTORY | NOFOLLOW);

/**
 * The pipelines folder, made when missing and held open: each part is
 * opened inside the one before it without following a link, so swapping a
 * part for a link after this can't move where the file is written. Where
 * descriptors can't name folders, the folder's path, checked again later
 */
function holdDir(root: string): Held | null {
  if (!procFd) {
    const dir = ensureDir(root);
    if (!dir) return null;
    return {
      dir,
      whereNow: () => (realDir(dir) === "dir" ? real(dir) : null),
      close: () => {},
    };
  }
  let fd: number | null = null;
  try {
    fd = openDir(root);
    if (fs.readlinkSync(`${PROC_FD}/${fd}`) !== root) throw new Error("moved");
    for (const part of [".agent-os", "pipelines"]) {
      const at = `${PROC_FD}/${fd}/${part}`;
      try {
        fs.mkdirSync(at, { mode: 0o755 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const next = openDir(at);
      fs.closeSync(fd);
      fd = next;
    }
  } catch {
    if (fd !== null) fs.closeSync(fd);
    return null;
  }
  const held = fd;
  return {
    dir: `${PROC_FD}/${held}`,
    whereNow: () => {
      try {
        return fs.readlinkSync(`${PROC_FD}/${held}`);
      } catch {
        return null;
      }
    },
    close: () => fs.closeSync(held),
  };
}

/**
 * Writes a pipeline file. `baseHash` null: a new one (refused as "taken"
 * when one is there by then); else an edit of the version with that hash
 * (refused as "changed" when the file is no longer it). The folder is held
 * open from its check to the rename, and must still be the project's own
 * pipelines folder just before and after it: a folder swapped for a link
 * mid-write gets nothing
 */
export function writeOne(
  folder: string | null | undefined,
  slug: string,
  text: string,
  { baseHash }: { baseHash: string | null }
): WriteResult {
  if (!SLUG.test(slug)) return { ok: false, refused: R.bad_file };
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > FILE_MAX) return { ok: false, refused: R.too_big };
  const check = pipelineFolderCheck(folder);
  if (check.state !== "ok")
    return {
      ok: false,
      refused: check.state === "missing" ? R.folder_missing : R.folder_refused,
    };
  const held = holdDir(check.root);
  if (!held) return { ok: false, refused: R.folder_refused };
  const expected = path.join(check.root, ".agent-os", "pipelines");
  const inPlace = () => held.whereNow() === expected;
  const name = `${slug}.json`;
  const tempName = `.${name}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const target = path.join(held.dir, name);
  const temp = path.join(held.dir, tempName);
  let fd: number | null = null;
  try {
    // Once the folders are there: they still mustn't be or hold AgentOS's own
    if (!inPlace() || pipelineFolderCheck(check.root).state !== "ok")
      return { ok: false, refused: R.folder_refused };
    fd = fs.openSync(
      temp,
      fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        NOFOLLOW,
      0o644
    );
    fs.writeSync(fd, bytes, 0, bytes.length, 0);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    // The file there now, just before it is replaced
    let there = false;
    try {
      fs.lstatSync(target);
      there = true;
    } catch {
      there = false;
    }
    if (baseHash === null) {
      if (there) return { ok: false, conflict: "taken" };
    } else {
      const now = there ? readAt(held.dir, slug) : null;
      if (!now || now.hash !== baseHash)
        return { ok: false, conflict: "changed" };
    }
    if (!inPlace()) return { ok: false, refused: R.folder_refused };
    fs.renameSync(temp, target);
    // Moved out of the project at the last moment: the file goes again
    if (!inPlace()) {
      fs.rmSync(target, { force: true });
      return { ok: false, refused: R.folder_refused };
    }
    return { ok: true, hash: sha256Hex(bytes) };
  } catch {
    return { ok: false, refused: R.write_failed };
  } finally {
    if (fd !== null) fs.closeSync(fd);
    fs.rmSync(temp, { force: true });
    held.close();
  }
}
