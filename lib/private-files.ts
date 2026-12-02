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
 * The folder, made 0700 if it isn't there. One already there must be a real
 * folder (not a link) of this user's; one left open by an older AgentOS is
 * closed. Its parent must exist.
 */
export function ensurePrivateDir(dir: string): void {
  try {
    fs.mkdirSync(dir, { mode: PRIVATE_DIR_MODE });
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory()) throw new Error(`${dir} is not a folder`);
  const uid = process.getuid?.();
  if (uid !== undefined && stat.uid !== uid)
    throw new Error(`${dir} belongs to another user`);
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
 * Saves an upload into the temp upload folder under a name of its own (two
 * "image.png" in the same millisecond don't collide); its path
 */
export function saveTempUpload(
  data: Buffer,
  filename: string | undefined,
  mimeType: string | undefined,
  dir: string = tempUploadDir()
): string {
  ensurePrivateDir(dir);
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
