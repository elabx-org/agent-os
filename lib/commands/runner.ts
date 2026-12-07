/**
 * The running side of a command run, wherever it runs: a linked machine
 * (its 'run' row, asked by its hub through lib/commands/machine.ts) or this
 * server for its own runs (its 'sent' row with machine_id "hub",
 * lib/commands/local.ts). Sets up the throwaway folder, starts the wrapper
 * (lib/commands/exec.ts), follows it to its end through its state file,
 * cancels it, and clears up after it. The supervisor ticks only while a
 * run here is going or its end isn't recorded yet. Server only.
 */

import fs from "fs";
import fsp from "fs/promises";
import { getDb } from "../db";
import { KEEP_DONE_MS, KEEP_FAILED_MS, isOver } from "../jobs/types";
import { makeWorkFolder, removeJobFiles, type Kept } from "../jobs/runner";
import { parseJson, updateJob, type JobRole, type JobRow } from "../jobs/store";
import {
  cancelRun,
  childAlive,
  killOrphan,
  readState,
  removeRunDir,
  runPaths,
  runsRoot,
  startWrapper,
  wrapperAlive,
} from "./exec";
import { keepAfterEnd, runFolder, sweepKept } from "./kept-store";
import {
  isSpaceStep,
  makeSpace,
  sweepSpaces,
  enterSpace,
} from "../pipelines/space";
import { spaceStepOf } from "../pipelines/space-store";
import { simOfTask } from "../pipelines/sim-steps";
import {
  abortSimStep,
  simStepGoing,
  startPoseStep,
  startSimStep,
} from "../pipelines/sim-exec";
import { startAgentStep } from "../pipelines/agent-exec";
import {
  agentOfTask,
  posesOfTask,
  reportOfTask,
} from "../pipelines/extra-steps";
import { readReports } from "../pipelines/junit-find";
import {
  CMD_ID,
  HERE,
  RUNS_TOTAL,
  endState,
  signalName,
  type CommandLogMeta,
  type EndReason,
} from "./types";

const SUPERVISE_MS = 2000;
/** Past its limit this long and still going: AgentOS stops it itself */
const BACKSTOP_MS = 60_000;
/** A wrapper that never wrote its state this long after starting is gone */
const NO_STATE_MS = 30_000;
/** Runs whose end is still to be recorded are followed this long after it */
const UNFINISHED_MS = 24 * 60 * 60 * 1000;
/**
 * Nothing of a run seen running and no end written: only this long after
 * that is it lost. Its wrapper may be writing its end just then (it waits
 * for what the command left running, a few seconds)
 */
export const LOST_AFTER_MS = 15_000;

const shared = globalThis as typeof globalThis & {
  __agentosCommandRunner?: {
    timer: NodeJS.Timeout | null;
    /** Runs being set up right now */
    starting: Set<string>;
    working: boolean;
    /** When a run was first seen with nothing of it running and no end */
    silent: Map<string, number>;
    /** Runs whose files to keep are being set aside now */
    keeping: Set<string>;
  };
};
const state = () =>
  (shared.__agentosCommandRunner ??= {
    timer: null,
    starting: new Set(),
    working: false,
    silent: new Map(),
    keeping: new Set(),
  });

export const isStarting = (id: string) => state().starting.has(id);

/** The rows this process runs: its own role's command runs */
function ownRows(where: string, values: unknown[] = []): JobRow[] {
  return getDb()
    .prepare(
      `SELECT * FROM machine_jobs WHERE kind = 'command'
         AND (role = 'run' OR (role = 'sent' AND machine_id = '${HERE}'))
         AND ${where} ORDER BY created_at`
    )
    .all(...values) as JobRow[];
}

export const logMetaOf = (row: Pick<JobRow, "log_meta">): CommandLogMeta =>
  parseJson<CommandLogMeta>(row.log_meta) ?? {
    dropped: 0,
    cutAt: null,
    final: false,
  };

/**
 * Over, with files to keep and nothing recorded of them yet: once its end
 * is recorded (or it never ran), they are set aside
 */
export const needsKeep = (row: JobRow): boolean =>
  isOver(row.state) &&
  (!row.started_at || logMetaOf(row).final) &&
  ((!!row.keep && !row.kept) || needsTests(row));

/** A pipeline step asked for its test report, and it isn't looked for yet */
const needsTests = (row: JobRow): boolean =>
  !!row.started_at &&
  (row.tests ?? null) === null &&
  reportOfTask(row.task) !== null;

/** Going, or over with its end (or its kept files) not yet recorded */
function unfinished(now = Date.now()): JobRow[] {
  return ownRows(
    `(state IN ('sending', 'running') OR (state IN ('done', 'failed', 'stopped') AND (ended_at IS NULL OR ended_at > ?)))`,
    [now - UNFINISHED_MS]
  ).filter(
    (row) =>
      !isOver(row.state) ||
      (row.started_at !== null && !logMetaOf(row).final) ||
      needsKeep(row)
  );
}

/** Sets aside its files to keep, once, in the background */
function keepFor(row: JobRow): void {
  const s = state();
  if (s.keeping.has(row.id) || s.starting.has(row.id)) return;
  s.keeping.add(row.id);
  void (async () => {
    if (needsTests(row)) await recordTests(row);
    if (row.keep && !row.kept) await keepAfterEnd(row);
  })()
    .catch((error) => console.error("[commands] keeping", row.id, error))
    .finally(() => s.keeping.delete(row.id));
}

/** Reads a step's test report in its copy, once: its summary, or "none" */
async function recordTests(row: JobRow): Promise<void> {
  const ask = reportOfTask(row.task);
  let found = null;
  try {
    const root = await runFolder(row.id);
    found =
      root && ask
        ? await readReports(
            root,
            ask === "auto" ? null : ask,
            row.started_at ?? null
          )
        : null;
  } catch (error) {
    console.error("[commands] test report", row.id, error);
  }
  updateJob(row.id, row.role, {
    tests: found ? JSON.stringify(found) : "none",
  });
}

export const isKeeping = (id: string) => state().keeping.has(id);

/** Where a run on this server ended ('sent' rows only: a machine's own 'run' rows don't say) */
function endStage(given: JobRow): Partial<JobRow> {
  if (given.role !== "sent") return {};
  const row = rowOf(given) ?? given;
  return {
    end_stage:
      row.started_at || given.started_at
        ? "run"
        : row.setup_at
          ? "setup"
          : "send",
  };
}

function fail(row: JobRow, error: string, reason: EndReason = "error"): void {
  const now = Date.now();
  updateJob(
    row.id,
    row.role,
    {
      ...endStage(row),
      state: "failed",
      step: null,
      error: error.slice(0, 500),
      end_reason: reason,
      ended_at: now,
      remove_at: now + KEEP_FAILED_MS,
      log_meta: JSON.stringify({
        ...logMetaOf(row),
        final: true,
      } satisfies CommandLogMeta),
    },
    ["sending", "running"]
  );
}

/**
 * Sets up the run's folder and starts it, in the background. `logPath`: the
 * hub's own log file, for a run on this server
 */
export interface StartOptions {
  /** Where the output goes; the run folder's own log.out unless given */
  logPath?: string;
  /** Where its code is; read from the row (a linked machine's 'run' row) unless given */
  kept?: () => Promise<Kept>;
  /** After its folder is made, or it failed: whatever the code left to tidy */
  cleanup?: () => Promise<void>;
}

export function startRun(row: JobRow, options: StartOptions = {}): void {
  const s = state();
  if (s.starting.has(row.id)) return;
  s.starting.add(row.id);
  void setUp(row, options)
    .catch((error) =>
      fail(
        row,
        error instanceof Error ? error.message : "It couldn't be set up"
      )
    )
    .finally(async () => {
      await options.cleanup?.().catch(() => {});
      s.starting.delete(row.id);
      // Stopped while it was being set up: what was made so far goes
      const now = rowOf(row);
      if (now && isOver(now.state) && !now.started_at) {
        await removeJobFiles(now).catch(() => {});
      }
      ensureSupervisor();
    });
}

const rowOf = (row: Pick<JobRow, "id" | "role">): JobRow | null =>
  (getDb()
    .prepare(`SELECT * FROM machine_jobs WHERE id = ? AND role = ?`)
    .get(row.id, row.role) as JobRow | undefined) ?? null;

async function setUp(row: JobRow, options: StartOptions): Promise<void> {
  if (!CMD_ID.test(row.id) || !row.command) {
    throw new Error("The run arrived incomplete");
  }
  // A step of a pipeline run that shares one copy of the code
  const bound = spaceStepOf(row.id);
  if (bound) return setUpInSpace(row, bound, options);
  // A simulator, agent or pose step runs only in its pipeline run's copy
  if (simOfTask(row.task) || agentOfTask(row.task) || posesOfTask(row.task))
    throw new Error("The run arrived incomplete");
  const kept = options.kept ? await options.kept() : parseJson<Kept>(row.code);
  if (!kept) throw new Error("The run arrived incomplete");
  // On this server: its code is ready, its copy is set up next
  if (row.role === "sent") {
    updateJob(row.id, row.role, { setup_at: Date.now() }, ["sending"]);
  }
  if (rowOf(row)?.state !== "sending") return;
  const fresh = rowOf(row) ?? row;
  const { cwd, cache } = await makeWorkFolder(fresh, kept, { strip: false });
  await options.cleanup?.().catch(() => {});
  if (rowOf(row)?.state !== "sending") return;
  updateJob(row.id, row.role, { step: "Starting" }, ["sending"]);
  await startWrapper({
    id: row.id,
    command: row.command,
    cwd,
    cache,
    limitMs: row.limit_ms ?? 30 * 60_000,
    logPath: options.logPath,
  });
  const began = updateJob(
    row.id,
    row.role,
    { state: "running", step: null, started_at: Date.now() },
    ["sending"]
  );
  // Stopped in the moment it started
  if (!began) await cancelRun(row.id, "cancelled");
}

/**
 * A pipeline step in its run's one copy of the code (lib/pipelines/space.ts):
 * the first step makes the copy from its code; a later one (or the first of
 * a run again from a step) works in the copy as the steps before it left
 * it. Everything after is a command run's own: its wrapper, its log, its
 * time limit
 */
async function setUpInSpace(
  row: JobRow,
  bound: NonNullable<ReturnType<typeof spaceStepOf>>,
  options: StartOptions
): Promise<void> {
  let place: { cwd: string; cache: string };
  if (bound.mode === "make") {
    const kept = options.kept
      ? await options.kept()
      : parseJson<Kept>(row.code);
    if (!kept) throw new Error("The run arrived incomplete");
    if (row.role === "sent") {
      updateJob(row.id, row.role, { setup_at: Date.now() }, ["sending"]);
    }
    if (rowOf(row)?.state !== "sending") return;
    place = await makeSpace(rowOf(row) ?? row, kept, bound.space_id);
    await options.cleanup?.().catch(() => {});
  } else {
    if (row.role === "sent") {
      updateJob(row.id, row.role, { setup_at: Date.now() }, ["sending"]);
    }
    if (rowOf(row)?.state !== "sending") return;
    updateJob(row.id, row.role, { step: "Using this run's copy of the code" }, [
      "sending",
    ]);
    place = await enterSpace(row, bound.space_id);
  }
  if (rowOf(row)?.state !== "sending") return;
  updateJob(row.id, row.role, { step: "Starting" }, ["sending"]);
  // A simulator step: AgentOS does it in this process, in the copy; no
  // shell runs its command
  const sim = simOfTask(row.task);
  const agent = agentOfTask(row.task);
  const poses = posesOfTask(row.task);
  if (sim) {
    await startSimStep(row, sim, place.cwd, options.logPath);
  } else if (agent) {
    await startAgentStep(row, agent, place.cwd, options.logPath);
  } else if (poses) {
    await startPoseStep(row, poses, place.cwd, options.logPath);
  } else {
    await startWrapper({
      id: row.id,
      command: row.command!,
      cwd: place.cwd,
      cache: place.cache,
      limitMs: row.limit_ms ?? 30 * 60_000,
      logPath: options.logPath,
    });
  }
  const began = updateJob(
    row.id,
    row.role,
    { state: "running", step: null, started_at: Date.now() },
    ["sending"]
  );
  if (!began) await cancelRun(row.id, "cancelled");
}

/**
 * Records how it ended, from the wrapper's final state. Also over a row
 * ended without it (an older build's sweep): the wrapper's word is the truth
 */
function finishFrom(
  row: JobRow,
  st: NonNullable<ReturnType<typeof readState>>
) {
  // Its end is recorded already
  if (isOver(row.state) && logMetaOf(row).final) return;
  state().silent.delete(row.id);
  const now = Date.now();
  const stopped = row.state === "stopped";
  const reason: EndReason = stopped
    ? ((row.end_reason as EndReason | null) ?? "cancelled")
    : (st.reason ?? "exit");
  const next = stopped ? "stopped" : endState(reason, st.exitCode);
  updateJob(
    row.id,
    row.role,
    {
      ...endStage(row),
      state: next,
      step: null,
      exit_code: st.exitCode,
      end_reason: reason,
      end_signal: reason === "signal" ? signalName(st.signal) : null,
      error:
        reason === "error"
          ? (st.error ?? "It couldn't start")
          : stopped
            ? row.error
            : null,
      ended_at: stopped ? (row.ended_at ?? now) : (st.endedAt ?? now),
      remove_at:
        (stopped ? row.remove_at : null) ??
        now + (next === "done" ? KEEP_DONE_MS : KEEP_FAILED_MS),
      log_meta: JSON.stringify({
        dropped: st.dropped,
        cutAt: st.cutAt,
        final: true,
      } satisfies CommandLogMeta),
    },
    ["sending", "running", "stopped", "failed", "done"]
  );
}

/** Looks at one run and moves it along */
export function supervise(row: JobRow, now = Date.now()): void {
  if (needsKeep(row)) return keepFor(row);
  if (row.state === "sending") return;
  if (!row.started_at) return;
  const st = readState(row.id);
  if (st?.final) return finishFrom(row, st);
  const limit = (row.limit_ms ?? 0) + (row.started_at ?? now);
  // A simulator step going in this process keeps its own limit
  if (simStepGoing(row.id)) {
    if (row.state === "running" && now > limit + BACKSTOP_MS)
      abortSimStep(row.id, "timeout");
    return;
  }
  if (st && wrapperAlive(row.id, st)) {
    // The wrapper keeps its own limit; this only if it somehow didn't
    if (row.state === "running" && now > limit + BACKSTOP_MS) {
      void cancelRun(row.id, "timeout");
    }
    return;
  }
  if (st && childAlive(st)) {
    // The wrapper is gone but the command isn't: its limit still holds
    if (now > limit + BACKSTOP_MS) killOrphan(st);
    return;
  }
  if (!st && now - row.started_at < NO_STATE_MS) return;
  // Seen so once: its end may be being written; lost only if it stays so
  const silent = state().silent;
  const since = silent.get(row.id) ?? now;
  silent.set(row.id, since);
  if (now - since < LOST_AFTER_MS) return;
  silent.delete(row.id);
  // Nothing of it runs and it never said how it ended
  const meta = logMetaOf(row);
  if (row.state === "stopped") {
    updateJob(row.id, row.role, {
      log_meta: JSON.stringify({
        ...meta,
        dropped: st?.dropped ?? meta.dropped,
        cutAt: st?.cutAt ?? meta.cutAt,
        final: true,
      } satisfies CommandLogMeta),
    });
    return;
  }
  fail(
    {
      ...row,
      log_meta: JSON.stringify({
        ...meta,
        dropped: st?.dropped ?? 0,
        cutAt: st?.cutAt ?? null,
      }),
    },
    "AgentOS lost track of it. The machine may have restarted.",
    "lost"
  );
}

/** Every run here, once */
export async function superviseAll(now = Date.now()): Promise<number> {
  const rows = unfinished(now);
  for (const row of rows) {
    try {
      supervise(row, now);
    } catch (error) {
      console.error("[commands] supervise", row.id, error);
    }
  }
  return unfinished(now).length;
}

/** The supervisor runs while anything here is going; it stops itself */
export function ensureSupervisor(): void {
  const s = state();
  if (s.timer) return;
  s.timer = setInterval(() => {
    if (s.working) return;
    s.working = true;
    void superviseAll()
      .then((left) => {
        if (left === 0 && s.starting.size === 0 && s.timer) {
          clearInterval(s.timer);
          s.timer = null;
        }
      })
      .catch((error) => console.error("[commands] supervisor:", error))
      .finally(() => {
        s.working = false;
      });
  }, SUPERVISE_MS);
  s.timer.unref();
}

/** Stops a run here: the wrapper stops the whole group */
export async function stopRun(
  given: JobRow,
  reason: "cancelled" | "switch_off"
): Promise<JobRow | null> {
  let row = given;
  // One that has just ended is recorded as it ended, not as cancelled
  if (!isOver(row.state) && row.started_at) {
    try {
      supervise(row);
    } catch (error) {
      console.error("[commands] stop", row.id, error);
    }
    row = rowOf(row) ?? row;
  }
  if (isOver(row.state) && row.started_at) {
    // Ended here without its wrapper's word (an older build's sweep) while
    // the wrapper still runs: what it runs stops all the same
    const st = readState(row.id);
    if (st && !st.final && wrapperAlive(row.id, st)) {
      await cancelRun(row.id, reason);
    }
  }
  if (!isOver(row.state)) {
    const now = Date.now();
    updateJob(
      row.id,
      row.role,
      {
        ...endStage(row),
        state: "stopped",
        step: null,
        end_reason: reason,
        ended_at: now,
        remove_at: now + KEEP_FAILED_MS,
      },
      ["queued", "sending", "running"]
    );
    if (row.started_at) {
      abortSimStep(row.id, reason);
      await cancelRun(row.id, reason);
    }
  }
  const now = rowOf(row);
  // Never started: nothing of it runs, so what it left goes at once
  if (now && !now.started_at && !state().starting.has(row.id)) {
    updateJob(row.id, row.role, {
      log_meta: JSON.stringify({ ...logMetaOf(now), final: true }),
    });
    await removeJobFiles(now).catch(() => {});
  }
  ensureSupervisor();
  return rowOf(row);
}

/**
 * At boot: runs still going carry on under the supervisor; one that was
 * being set up when AgentOS stopped can't be finished and fails
 */
export async function resumeRuns(): Promise<void> {
  for (const row of ownRows(`state = 'sending' AND folder IS NOT NULL`)) {
    fail(row, "AgentOS restarted while it was being set up. Run it again.");
    const now = rowOf(row);
    if (now) await removeJobFiles(now).catch(() => {});
  }
  // A pipeline step setting up in its run's copy: its copy's sweep tidies up
  for (const row of ownRows(`state = 'sending' AND folder IS NULL`)) {
    if (isSpaceStep(row.id))
      fail(row, "AgentOS restarted while it was being set up. Run it again.");
  }
  if (unfinished().length > 0) ensureSupervisor();
}

/** Often: folders of ended runs, and run folders past their time or the space */
export async function sweepRuns(now = Date.now()): Promise<void> {
  for (const row of ownRows(
    `state IN ('done', 'failed', 'stopped') AND folder IS NOT NULL AND remove_at IS NOT NULL AND remove_at <= ?`,
    [now]
  )) {
    if (state().starting.has(row.id)) continue;
    // Its files to keep are still to be set aside from its folder
    if (keepPending(row, now)) continue;
    await removeJobFiles(row).catch((error) =>
      console.error("[commands] clearing", row.id, error)
    );
  }
  // Its code never arrived (the hub went away mid-way)
  for (const row of ownRows(
    `state = 'sending' AND folder IS NULL AND created_at < ?`,
    [now - 30 * 60_000]
  )) {
    if (!state().starting.has(row.id)) fail(row, "Its code never arrived.");
  }
  // Never set aside within a day: it won't be now
  for (const row of ownRows(
    `keep IS NOT NULL AND kept IS NULL AND state IN ('done', 'failed', 'stopped') AND ended_at < ?`,
    [now - UNFINISHED_MS]
  )) {
    if (state().keeping.has(row.id)) continue;
    updateJob(row.id, row.role, {
      kept: JSON.stringify({
        state: "failed",
        items: [],
        expiresAt: null,
        why: "slow",
      }),
    });
  }
  await sweepRunDirs(now);
  await sweepKept(now, (id) => state().keeping.has(id)).catch((error) =>
    console.error("[commands] kept files:", error)
  );
  // Pipeline runs' copies of the code (lib/pipelines/space.ts)
  await sweepSpaces(now).catch((error) =>
    console.error("[commands] pipeline copies:", error)
  );
}

/** Its kept files are still to be set aside (within a day of its end) */
const keepPending = (
  row: Pick<JobRow, "id" | "keep" | "kept" | "ended_at">,
  now: number
) =>
  state().keeping.has(row.id) ||
  (!!row.keep &&
    !row.kept &&
    (row.ended_at === null || row.ended_at > now - UNFINISHED_MS));

/** Run folders whose row is gone, then the oldest ended ones over the space */
export async function sweepRunDirs(now = Date.now()): Promise<void> {
  const root = runsRoot();
  if (!fs.existsSync(root)) return;
  const names = (await fsp.readdir(root).catch(() => [] as string[])).filter(
    (name) => CMD_ID.test(name)
  );
  const rows = new Map(
    (
      getDb()
        .prepare(
          `SELECT id, state, ended_at, log_meta, keep, kept FROM machine_jobs WHERE kind = 'command'`
        )
        .all() as Pick<
        JobRow,
        "id" | "state" | "ended_at" | "log_meta" | "keep" | "kept"
      >[]
    ).map((r) => [r.id, r])
  );
  const sized: { id: string; bytes: number; endedAt: number }[] = [];
  let total = 0;
  for (const id of names) {
    const row = rows.get(id);
    if (!row) {
      // Only once nothing of it runs
      const st = readState(id);
      if (!st || st.final || !wrapperAlive(id, st)) await removeRunDir(id);
      continue;
    }
    let bytes = 0;
    for (const file of ["log.out", "tail.out", "spec.json", "state.json"]) {
      bytes +=
        (await fsp.stat(`${runPaths(id).dir}/${file}`).catch(() => null))
          ?.size ?? 0;
    }
    total += bytes;
    if (
      isOver(row.state) &&
      logMetaOf(row).final &&
      row.ended_at &&
      !keepPending(row, now)
    ) {
      sized.push({ id, bytes, endedAt: row.ended_at });
    }
  }
  sized.sort((a, b) => a.endedAt - b.endedAt);
  for (const run of sized) {
    if (total <= RUNS_TOTAL) break;
    await removeRunDir(run.id);
    total -= run.bytes;
  }
}

/** The run folder's own log, for the hub to fetch by offset */
export function runLogSize(id: string): number {
  try {
    return fs.statSync(runPaths(id).log).size;
  } catch {
    return 0;
  }
}
