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
import {
  insertJob,
  jobRow,
  jobsIn,
  updateJob,
  type JobRow,
} from "../jobs/store";
import { isOver } from "../jobs/types";
import { readState, readTailSnapshot, runPaths, runsRoot } from "./exec";
import {
  KEPT_ITEMS_MAX,
  cleanKeepList,
  parseKept,
  type KeptReport,
} from "./keep";
import { removeKept } from "./kept-store";
import { parseTests } from "../pipelines/junit";
import { homeStartOptions, homeStepCheck } from "../pipelines/machine";
import { PipelineRefused } from "../pipelines/on";
import { prepareSpace, SpaceRefused } from "../pipelines/space";
import { cleanSpaceWire } from "../pipelines/space-wire";
import {
  SIM_COMMAND,
  cleanSimWire,
  simKeep,
  simTask,
  type SimWire,
} from "../pipelines/sim-steps";
import type { SpaceWire } from "../pipelines/types";
import {
  AGENT_COMMAND,
  POSES_COMMAND,
  cleanAgentWire,
  cleanPoseWire,
  cleanReport,
  poseKeep,
  stepTask,
  type AgentWire,
  type PoseWire,
  type ReportAsk,
} from "../pipelines/extra-steps";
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
  /**
   * keep: what to set aside when it ends (lib/commands/keep.ts); [] for
   * none. report: a pipeline step's test report to look for when it ends
   */
  run: {
    command: string;
    limitMs: number;
    keep: string[];
    report?: ReportAsk;
  };
  /** A pipeline step in its run's one copy of the code (lib/pipelines/space.ts) */
  space?: SpaceWire;
  /**
   * A pipeline's simulator step (lib/pipelines/sim-steps.ts): AgentOS does
   * it here itself, in the run's copy; no shell runs its command
   */
  sim?: SimWire;
  /** A pipeline's agent step: AgentOS runs Claude here itself, in the run's copy */
  agent?: AgentWire;
  /** A pipeline's screenshots in each pose: AgentOS takes them here itself */
  poses?: PoseWire;
}

/** The hub's prepare body for a command run, field by field; null when wrong */
export function cleanCommandPrepare(value: unknown): CommandPrepareBody | null {
  const v = value as Partial<CommandPrepareBody> | null;
  if (!v || typeof v !== "object" || v.kind !== "command") return null;
  const command = cleanCommandText(v.run?.command);
  if (!command.ok) return null;
  const code = cleanCode(v);
  if (!code) return null;
  // A simulator step: only inside a pipeline run's copy, its command the
  // fixed one for its kind, and what it keeps exactly its own screenshots
  let sim: SimWire | undefined;
  if (v.sim !== undefined) {
    const clean = cleanSimWire(v.sim);
    if (!clean || v.space === undefined) return null;
    if (command.text !== SIM_COMMAND[clean.kind]) return null;
    const own = simKeep(clean);
    const asked = cleanKeepList(v.run?.keep, KEPT_ITEMS_MAX);
    if (
      !asked.ok ||
      asked.paths.length !== own.length ||
      asked.paths.some((p, i) => p !== own[i])
    )
      return null;
    sim = clean;
  }
  // An agent step: only inside a pipeline run's copy, its command the fixed one
  let agent: AgentWire | undefined;
  if (v.agent !== undefined) {
    const clean = cleanAgentWire(v.agent);
    if (!clean || v.space === undefined || sim) return null;
    if (command.text !== AGENT_COMMAND) return null;
    agent = clean;
  }
  // Screenshots in each pose: the same, and what it keeps exactly its own
  let poses: PoseWire | undefined;
  if (v.poses !== undefined) {
    const clean = cleanPoseWire(v.poses);
    if (!clean || v.space === undefined || sim || agent) return null;
    if (command.text !== POSES_COMMAND) return null;
    const own = poseKeep(clean);
    const asked = cleanKeepList(v.run?.keep, KEPT_ITEMS_MAX);
    if (
      !asked.ok ||
      asked.paths.length !== own.length ||
      asked.paths.some((p, i) => p !== own[i])
    )
      return null;
    poses = clean;
  }
  // Checked here again: the hub's word on what to keep is a path inside the code
  const keep =
    sim || poses
      ? cleanKeepList(v.run?.keep, KEPT_ITEMS_MAX)
      : cleanKeepList(v.run?.keep);
  if (!keep.ok) return null;
  // A test report to look for: "auto", or a pattern inside the code
  const rawReport = v.run?.report;
  let report: ReportAsk | undefined;
  if (rawReport !== undefined) {
    const clean = rawReport === "auto" ? "auto" : cleanReport(rawReport);
    if (!clean || v.space === undefined) return null;
    report = clean;
  }
  // A pipeline step's copy: asked for and wrong, it is refused, never run
  // without it. A step that doesn't make the copy, or a machine project's,
  // brings no code
  let space: SpaceWire | undefined;
  if (v.space !== undefined) {
    const clean = cleanSpaceWire(v.space);
    if (!clean) return null;
    if ((clean.mode !== "make" || clean.home) && code.repo !== null)
      return null;
    space = clean;
  }
  return {
    kind: "command",
    title: cleanTitle(v.title) || defaultTitle(command.text),
    origin: cleanOrigin(v.origin),
    ...code,
    run: {
      command: command.text,
      limitMs: clampLimitMs(v.run?.limitMs),
      keep: keep.paths,
      ...(report ? { report } : {}),
    },
    ...(space ? { space } : {}),
    ...(sim ? { sim } : {}),
    ...(agent ? { agent } : {}),
    ...(poses ? { poses } : {}),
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
  // A pipeline step: a machine project's checked here (its Labs, the project,
  // the approved version, the step word for word), then its copy
  if (body.space) {
    if (body.space.home) {
      const check = homeStepCheck(body.space.key, body.space.idx, {
        ...body.run,
        sim: body.sim ?? null,
        agent: body.agent ?? null,
        poses: body.poses ?? null,
      });
      if (!check.ok) throw new JobRefused(check.error, check.status);
    }
    try {
      prepareSpace(id, body.space, "run");
    } catch (error) {
      if (error instanceof SpaceRefused)
        throw new JobRefused(error.message, error.status);
      throw error;
    }
  }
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
    task:
      body.agent || body.poses || body.run.report
        ? stepTask({
            sim: body.sim,
            agent: body.agent,
            poses: body.poses,
            report: body.run.report,
          })
        : body.sim
          ? simTask(body.sim)
          : "",
    command: body.run.command,
    limit_ms: body.run.limitMs,
    keep: body.run.keep.length ? JSON.stringify(body.run.keep) : null,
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
  // A machine project's step: checked again, and its code is this machine's own
  let options: ReturnType<typeof homeStartOptions>;
  try {
    options = homeStartOptions(row);
  } catch (error) {
    void stopRun(row, "cancelled");
    if (error instanceof PipelineRefused)
      throw new JobRefused(error.message, error.status);
    throw error;
  }
  startRun(row, options);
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
    signal: row.end_signal ?? null,
    // Always said by this build, so the hub can tell an older machine
    kept: keptReport(row),
    // A step's test report, once looked for
    ...(row.tests ? { tests: testsReport(row.tests) } : {}),
  };
}

/** A step's test report as the hub reads it: its summary, or "none" */
function testsReport(raw: string): unknown {
  return parseTests(raw) ?? "none";
}

/** What it kept, as the hub reads it (lib/commands/keep.ts cleanKeptReport) */
function keptReport(row: JobRow): KeptReport {
  if (!row.keep) return { state: "none", items: [], expiresAt: null };
  const kept = parseKept(row.kept);
  if (!kept) return { state: "pending", items: [], expiresAt: null };
  return {
    state: kept.state === "unsupported" ? "failed" : kept.state,
    items: kept.items,
    expiresAt: kept.expiresAt,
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

/**
 * The hub's user removed a run's kept files: they go now, and the run's row
 * (when it is still here) says so
 */
export async function removeKeptHere(id: string): Promise<boolean> {
  if (!(await removeKept(id))) return false;
  const row = jobRow(id, "run");
  if (row && row.kind === "command" && row.keep) {
    const kept = parseKept(row.kept);
    updateJob(id, "run", {
      kept: JSON.stringify({
        state: "removed",
        items: kept?.items ?? [],
        expiresAt: kept?.expiresAt ?? null,
      }),
    });
  }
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
