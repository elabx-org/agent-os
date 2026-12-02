/**
 * Files only this user may read: pictures, files and recordings sent from
 * the app sit in the shared temp folder (/tmp on Linux) until Claude reads
 * them, so their folders are 0700 and the files 0600, made with those modes
 * rather than loosened first and tightened after.
 */

import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

export const PRIVATE_DIR_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

/**
 * A folder AgentOS can't keep private: a link, a file, or another user's
 * (on a shared machine, someone made it first). Its message is for people.
 */
export class PrivateDirError extends Error {}

/** Whether `dir` is a real folder (not a link) of this user's */
export function isOwnDir(dir: string, uid = process.getuid?.()): boolean {
  try {
    const stat = fs.lstatSync(dir);
    return stat.isDirectory() && (uid === undefined || stat.uid === uid);
  } catch {
    return false;
  }
}

/**
 * The folder, made 0700 if it isn't there. One already there must be a real
 * folder (not a link) of this user's; one left open by an older AgentOS is
 * closed. Its parent must exist.
 */
export function ensurePrivateDir(dir: string, uid = process.getuid?.()): void {
  try {
    fs.mkdirSync(dir, { mode: PRIVATE_DIR_MODE });
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory())
    throw new PrivateDirError(`${dir} is not a folder AgentOS can use`);
  if (uid !== undefined && stat.uid !== uid)
    throw new PrivateDirError(
      `${dir} belongs to another user on this machine, so AgentOS won't put your files there`
    );
  if (stat.mode & 0o077) fs.chmodSync(dir, PRIVATE_DIR_MODE);
}

/** A new file, 0600 from the start; never over one already there */
export function writePrivateFile(file: string, data: Buffer | string): void {
  fs.writeFileSync(file, data, { mode: PRIVATE_FILE_MODE, flag: "wx" });
}

/** Where pictures and files sent from the app wait for Claude */
export const tempUploadDir = () =>
  path.join(os.tmpdir(), "agent-os-screenshots");

/**
 * Where they go instead when the temp folder's name is taken by another
 * user or a link: inside AgentOS's own folder, which only this user has
 */
export const fallbackUploadDir = () =>
  path.join(
    process.env.AGENT_OS_HOME || path.join(os.homedir(), ".agent-os"),
    "uploads"
  );

/**
 * The folder an upload goes in, made private: the temp one, or when that
 * can't be ours, the fallback
 */
export function uploadDir(uid = process.getuid?.()): string {
  const temp = tempUploadDir();
  try {
    ensurePrivateDir(temp, uid);
    return temp;
  } catch (error) {
    if (!(error instanceof PrivateDirError)) throw error;
    const fallback = fallbackUploadDir();
    console.warn(`${error.message}; using ${fallback} instead`);
    fs.mkdirSync(path.dirname(fallback), {
      recursive: true,
      mode: PRIVATE_DIR_MODE,
    });
    ensurePrivateDir(fallback, uid);
    return fallback;
  }
}

/**
 * The upload folders whose pictures may be shown or offered: only real
 * folders of this user's, so one another user made (or a link) is ignored
 */
export function trustedUploadDirs(uid = process.getuid?.()): string[] {
  return [tempUploadDir(), fallbackUploadDir()].filter((dir) =>
    isOwnDir(dir, uid)
  );
}

const IMAGE = /\.(?:png|jpe?g|gif|webp|heic|heif|bmp)$/i;

/** The newest pictures in the trusted upload folders, newest first */
export async function recentUploadImages(
  limit: number,
  uid = process.getuid?.()
): Promise<{ path: string; size: number; mtime: number }[]> {
  const found = await Promise.all(
    trustedUploadDirs(uid).map(async (dir) => {
      let names: string[];
      try {
        names = await fs.promises.readdir(dir);
      } catch {
        return [];
      }
      return Promise.all(
        names
          .filter((name) => IMAGE.test(name))
          .map(async (name) => {
            const file = path.join(dir, name);
            try {
              // Not followed: a link can't bring in a file from elsewhere
              const stat = await fs.promises.lstat(file);
              return stat.isFile() && (uid === undefined || stat.uid === uid)
                ? { path: file, size: stat.size, mtime: stat.mtimeMs }
                : null;
            } catch {
              return null;
            }
          })
      );
    })
  );
  return found
    .flat()
    .filter((s): s is NonNullable<typeof s> => !!s)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit);
}

/**
 * Saves an upload into the temp upload folder under a name of its own (two
 * "image.png" in the same millisecond don't collide); its path
 */
export function saveTempUpload(
  data: Buffer,
  filename: string | undefined,
  mimeType: string | undefined,
  dir?: string
): string {
  if (dir) ensurePrivateDir(dir);
  else dir = uploadDir();
  const ext = mimeType?.split("/")[1] || "png";
  const safeName = filename?.replace(/[^a-zA-Z0-9._-]/g, "_") || "screenshot";
  const uniqueName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeName}`;
  // A name with its own extension keeps it (notes.txt, not notes.txt.plain)
  const finalName = /\.[a-zA-Z0-9]{1,8}$/.test(safeName)
    ? uniqueName
    : `${uniqueName}.${ext}`;
  const file = path.join(dir, finalName);
  writePrivateFile(file, data);
  return file;
}
