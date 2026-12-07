/**
 * Finds and reads a step's test report in the run's copy of the code, on
 * the machine that ran the step, once the step has ended: the files the
 * step's "report" names (a path or a pattern), else the usual places
 * (lib/pipelines/junit.ts AUTO_REPORTS). Only plain files inside the copy,
 * never a link, written since the step started, and only so many and so
 * large. Server only; the folder walk is bounded.
 */

import fsp from "node:fs/promises";
import path from "node:path";
import {
  AUTO_REPORTS,
  REPORT_FILE_MAX,
  REPORT_FILES_MAX,
  REPORT_TOTAL_MAX,
  patternTest,
  readJunit,
  summarize,
  type ReadResult,
} from "./junit";
import type { TestSummary } from "./types";

/** Folders never looked in: build output and other people's code */
const SKIP = new Set([".git", "node_modules", ".jobs", "DerivedData", "Pods"]);
const ENTRIES_MAX = 20_000;
const DEPTH_MAX = 12;

/** The report files under `root` whose path matches, oldest name first */
export async function findReports(
  root: string,
  patterns: readonly string[],
  since: number | null
): Promise<string[]> {
  const tests = patterns.map(patternTest);
  const found: string[] = [];
  let seen = 0;
  const walk = async (dir: string, rel: string, depth: number) => {
    if (found.length >= REPORT_FILES_MAX || depth > DEPTH_MAX) return;
    const entries = await fsp
      .readdir(dir, { withFileTypes: true })
      .catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (++seen > ENTRIES_MAX || found.length >= REPORT_FILES_MAX) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) await walk(path.join(dir, e.name), r, depth + 1);
        continue;
      }
      if (!e.isFile() || !r.toLowerCase().endsWith(".xml")) continue;
      if (!tests.some((t) => t(r))) continue;
      if (since !== null) {
        const st = await fsp.lstat(path.join(dir, e.name)).catch(() => null);
        if (!st || st.mtimeMs < since - 2000) continue;
      }
      found.push(r);
    }
  };
  await walk(root, "", 0);
  return found;
}

/** The step's report, read; null when there is none (or none could be read) */
export async function readReports(
  root: string,
  pattern: string | null,
  since: number | null
): Promise<TestSummary | null> {
  const realRoot = await fsp.realpath(root).catch(() => null);
  if (!realRoot) return null;
  const files = await findReports(
    realRoot,
    pattern ? [pattern] : AUTO_REPORTS,
    since
  );
  const read: { path: string; read: ReadResult }[] = [];
  let total = 0;
  for (const rel of files) {
    const full = path.join(realRoot, rel);
    const st = await fsp.lstat(full).catch(() => null);
    if (!st || !st.isFile() || st.isSymbolicLink()) continue;
    if (st.size > REPORT_FILE_MAX) {
      read.push({ path: rel, read: { ok: false, why: "too_big" } });
      continue;
    }
    if (total + st.size > REPORT_TOTAL_MAX) break;
    const real = await fsp.realpath(full).catch(() => null);
    if (!real || !real.startsWith(realRoot + path.sep)) continue;
    const handle = await fsp.open(real, "r").catch(() => null);
    if (!handle) continue;
    try {
      const buf = Buffer.alloc(Math.min(st.size, REPORT_FILE_MAX));
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      total += bytesRead;
      read.push({
        path: rel,
        read: readJunit(buf.subarray(0, bytesRead).toString("utf8")),
      });
    } finally {
      await handle.close();
    }
  }
  return summarize(read);
}
