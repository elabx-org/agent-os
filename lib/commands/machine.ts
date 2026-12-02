/**
 * Command runs on a linked machine, as its hub asks for them through the
 * job inbox (app/api/link/inbox/job/*). The machine holds the owner's word
 * itself: a run is prepared and started only while its hub, proven on a
 * sealed link, says chats may run commands here (lib/link/machine.ts
 * hubCommands) and sessions may use it at all. The hub's request names the
 * command and the code; everything else (the shell, the environment, the
 * limits on time, output and how many run at once) is this machine's own.
 * Server only.
 */

import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { freeBytes } from "../backup/store";
import { hubAgents, hubCommands } from "../link/machine";
import {
  JobRefused,
  MIN_FREE,
  cacheFor,
  cleanCode,
  cleanOrigin,
  locateRepo,
  type Kept,
  type PrepareBody,
} from "../jobs/runner";
import { insertJob, jobRow, jobsIn, type JobRow } from "../jobs/store";
import { isOver } from "../jobs/types";
import { readState, readTailSnapshot, runPaths, runsRoot } from "./exec";
import {
  ensureSupervisor,
  logMetaOf,
  resumeRuns,
  runLogSize,
  startRun,
  stopRun,
  supervise,
  sweepRuns,
} from "./runner";
import {
  CHUNK_MAX,
  CMD_ID,
  SLOTS,
  TAIL_BYTES,
  clampLimitMs,
  cleanCommandText,
  cleanTitle,
  commandResultText,
  defaultTitle,
  type CommandReport,
  type EndReason,
} from "./types";

export interface CommandPrepareBody extends Pick<
  PrepareBody,
  "origin" | "repo" | "head" | "snapshot"
> {
  kind: "command";
  title: string;
  run: { command: string; limitMs: number };
}

/** The hub's prepare body for a command run, field by field; null when wrong */
export function cleanCommandPrepare(value: unknown): CommandPrepareBody | null {
  const v = value as Partial<CommandPrepareBody> | null;
  if (!v || typeof v !== "object" || v.kind !== "command") return null;
  const command = cleanCommandText(v.run?.command);
  if (!command.ok) return null;
  const code = cleanCode(v);
  if (!code) return null;
  return {
    kind: "command",
    title: cleanTitle(v.title) || defaultTitle(command.text),
    origin: cleanOrigin(v.origin),
    ...code,
    run: { command: command.text, limitMs: clampLimitMs(v.run?.limitMs) },
  };
}

/** Commands are allowed here now: the hub's word, and its sessions may use this machine */
const allowed = () => hubCommands() && hubAgents() === true;

const OFF = "Commands aren't allowed on this machine.";

/** Command runs here getting ready or running */
const activeHere = () =>
  jobsIn("run", ["sending", "running"], undefined, "command");

/** Step one: where its code comes from here, and what of it is here already */
export async function prepareCommand(
  id: string,
  body: CommandPrepareBody
): Promise<{ have: string[] }> {
  if (!CMD_ID.test(id)) throw new JobRefused("Not a command run");
  if (!allowed()) throw new JobRefused(OFF, 403);
  if (jobRow(id, "run")) throw new JobRefused("This run is already here", 409);
  if (activeHere().length >= SLOTS) {
    throw new JobRefused(
      `This machine is already running ${SLOTS} commands.`,
      429
    );
  }
  const free = await freeBytes().catch(() => null);
  if (free !== null && free < MIN_FREE) {
    throw new JobRefused("This machine is nearly out of disk space", 507);
  }
  const { repo, have, slug } = await locateRepo(body);
  const kept: Kept = {
    subdir: body.repo?.subdir ?? "",
    head: body.head,
    snapshot: body.snapshot,
    from: body.origin.from,
    slug,
  };
  insertJob({
    id,
    role: "run",
    kind: "command",
    machine_id: "hub",
    origin_session: body.origin.session,
    origin_name: body.origin.name,
    title: body.title,
    task: "",
    command: body.run.command,
    limit_ms: body.run.limitMs,
    state: "sending",
    step: "Receiving the code",
    repo,
    cache: cacheFor(slug),
    code: JSON.stringify(kept),
  });
  return { have };
}

/** Step three: its code is here; the folder is made and the command started */
export function startCommand(id: string): void {
  const row = jobRow(id, "run");
  if (!row || row.kind !== "command" || row.state !== "sending") {
    throw new JobRefused("This run can't start", 409);
  }
  if (!allowed()) {
    void stopRun(row, "switch_off");
    throw new JobRefused(OFF, 403);
  }
  startRun(row);
}

/** How it is doing, for the hub */
export async function commandReport(id: string): Promise<CommandReport | null> {
  let row = jobRow(id, "run");
  if (!row || row.kind !== "command") return null;
  try {
    supervise(row);
  } catch (error) {
    console.error("[commands] report", id, error);
  }
  row = jobRow(id, "run") ?? row;
  const st = row.started_at ? readState(id) : null;
  const meta = logMetaOf(row);
  const final = isOver(row.state) && (meta.final || !row.started_at);
  return {
    state: row.state,
    step: row.step,
    question: null,
    jobSession: null,
    result: isOver(row.state) ? resultLine(row) : null,
    changed: null,
    patch: false,
    error: row.error,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    exitCode: row.exit_code,
    endReason: (row.end_reason as EndReason | null) ?? null,
    log: {
      size: runLogSize(id),
      dropped: st?.dropped ?? meta.dropped,
      cutAt: st?.cutAt ?? meta.cutAt,
      final,
    },
    // The newest output, while what comes after the head is held back
    tail: !final && st && !st.final ? readTailSnapshot(id, TAIL_BYTES) : null,
  };
}

function resultLine(row: JobRow): string {
  return commandResultText(
    {
      state: row.state,
      endReason: (row.end_reason as EndReason | null) ?? null,
      exitCode: row.exit_code,
      error: row.error,
      step: row.step,
      machineName: "this machine",
      machineId: "run",
      ahead: 0,
      offline: false,
      limitMs: row.limit_ms ?? 0,
      createdAt: row.created_at,
      startedAt: row.started_at,
      endedAt: row.ended_at,
    },
    Date.now()
  );
}

export type LogRange =
  | { ok: true; bytes: Buffer; size: number }
  | { ok: false; status: 404 | 416 };

/** Bytes [from, from + max) of its output, as far as there are any */
export async function readCommandLog(
  id: string,
  from: number,
  max: number
): Promise<LogRange> {
  const row = jobRow(id, "run");
  if (!row || row.kind !== "command") return { ok: false, status: 404 };
  const size = runLogSize(id);
  if (from > size) return { ok: false, status: 416 };
  const want = Math.min(max, CHUNK_MAX, size - from);
  if (want <= 0) return { ok: true, bytes: Buffer.alloc(0), size };
  const handle = await fsp.open(runPaths(id).log, "r");
  try {
    const bytes = Buffer.alloc(want);
    const { bytesRead } = await handle.read(bytes, 0, want, from);
    return { ok: true, bytes: bytes.subarray(0, bytesRead), size };
  } finally {
    await handle.close();
  }
}

/** The hub stopped it: the whole group goes */
export async function stopCommand(
  id: string,
  reason: "cancelled" | "switch_off"
): Promise<boolean> {
  const row = jobRow(id, "run");
  if (!row || row.kind !== "command") return false;
  await stopRun(row, reason);
  return true;
}

/** The hub turned commands off for this machine: everything going stops */
export async function cancelAllCommands(
  reason: "cancelled" | "switch_off"
): Promise<number> {
  const rows = activeHere();
  for (const row of rows) await stopRun(row, reason).catch(() => null);
  return rows.length;
}

/** At boot, on a linked machine */
export async function resumeCommands(): Promise<void> {
  await resumeRuns();
}

/** With the jobs' sweep, only once a command has ever run here */
export async function sweepCommandRuns(now = Date.now()): Promise<void> {
  if (
    !fs.existsSync(runsRoot()) &&
    jobsIn("run", ["sending"], undefined, "command").length === 0
  ) {
    return;
  }
  await sweepRuns(now);
  if (activeHere().length > 0) ensureSupervisor();
}
