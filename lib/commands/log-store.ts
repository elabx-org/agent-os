/**
 * Command runs' output on the hub: one append-only file per run in
 * ${AGENT_OS_HOME}/command-logs (0700, files 0600), named only by a checked
 * run id. A file's size is how far the hub has it, so a piece is appended
 * only when it starts exactly there: across reconnects and restarts every
 * byte is stored once. A run on this server writes its file directly
 * (lib/commands/local.ts). Not in SQLite. Server only.
 */

import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { agentosHome } from "./exec";
import { CMD_ID, HUB_LOG_MAX, HUB_LOGS_TOTAL } from "./types";

export const logsRoot = () => path.join(agentosHome(), "command-logs");

/** A run's log file; throws for anything but a command run's id */
export function logPath(id: string): string {
  if (!CMD_ID.test(id)) throw new Error("Not a command run");
  return path.join(logsRoot(), `${id}.log`);
}

export async function ensureLogsRoot(): Promise<void> {
  await fsp.mkdir(logsRoot(), { recursive: true, mode: 0o700 });
}

/** How much of it is here; 0 when nothing is */
export function logSize(id: string): number {
  try {
    return fs.statSync(logPath(id)).size;
  } catch {
    return 0;
  }
}

export const logExists = (id: string) => fs.existsSync(logPath(id));

/**
 * Appends `bytes` only when the file is exactly `from` long and stays
 * within the cap; false (nothing written) otherwise: a piece already here,
 * a gap, or too much
 */
export function appendAt(id: string, from: number, bytes: Uint8Array): boolean {
  const file = logPath(id);
  const size = logSize(id);
  if (size !== from) return false;
  if (from + bytes.length > HUB_LOG_MAX) return false;
  if (bytes.length === 0) return true;
  fs.mkdirSync(logsRoot(), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(file, "a", 0o600);
  try {
    fs.writeSync(fd, bytes);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

export type Range =
  | { ok: true; bytes: Buffer; from: number; size: number }
  | { ok: false; status: 404 | 416 };

/** Bytes [from, from + max) of what is here */
export async function readRange(
  id: string,
  from: number,
  max: number
): Promise<Range> {
  const file = logPath(id);
  let size: number;
  try {
    size = (await fsp.stat(file)).size;
  } catch {
    return from === 0
      ? { ok: true, bytes: Buffer.alloc(0), from, size: 0 }
      : { ok: false, status: 416 };
  }
  if (from > size) return { ok: false, status: 416 };
  const want = Math.max(0, Math.min(max, size - from));
  if (want === 0) return { ok: true, bytes: Buffer.alloc(0), from, size };
  const handle = await fsp.open(file, "r");
  try {
    const bytes = Buffer.alloc(want);
    const { bytesRead } = await handle.read(bytes, 0, want, from);
    return { ok: true, bytes: bytes.subarray(0, bytesRead), from, size };
  } finally {
    await handle.close();
  }
}

/** The last `bytes` of it, and where they start */
export async function readTail(
  id: string,
  bytes: number
): Promise<{ from: number; bytes: Buffer; size: number }> {
  const size = logSize(id);
  const from = Math.max(0, size - bytes);
  const range = await readRange(id, from, bytes);
  return range.ok
    ? { from, bytes: range.bytes, size: range.size }
    : { from: size, bytes: Buffer.alloc(0), size };
}

export async function removeLog(id: string): Promise<void> {
  await fsp.rm(logPath(id), { force: true });
}

/**
 * Logs whose run is gone go; then, over the total, the oldest ended ones
 * whose output is all here (one still coming in would start over). `runs`:
 * every command run the hub has, whether each has ended (and when), and
 * whether all its output is here. Answers the ids whose logs went for space
 */
export async function sweepLogs(
  runs: Map<string, { endedAt: number | null; final?: boolean }>,
  total = HUB_LOGS_TOTAL
): Promise<string[]> {
  if (!fs.existsSync(logsRoot())) return [];
  const names = await fsp.readdir(logsRoot()).catch(() => [] as string[]);
  const kept: { id: string; bytes: number; endedAt: number | null }[] = [];
  let sum = 0;
  for (const name of names) {
    const id = name.endsWith(".log") ? name.slice(0, -4) : "";
    if (!CMD_ID.test(id)) continue;
    const run = runs.get(id);
    if (!run) {
      await removeLog(id);
      continue;
    }
    const bytes = logSize(id);
    sum += bytes;
    kept.push({ id, bytes, endedAt: run.final === false ? null : run.endedAt });
  }
  const gone: string[] = [];
  const ended = kept
    .filter(
      (k): k is { id: string; bytes: number; endedAt: number } =>
        k.endedAt !== null
    )
    .sort((a, b) => a.endedAt - b.endedAt);
  for (const log of ended) {
    if (sum <= total) break;
    await removeLog(log.id);
    sum -= log.bytes;
    gone.push(log.id);
  }
  return gone;
}
