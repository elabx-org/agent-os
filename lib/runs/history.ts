/**
 * Earlier runs of the same thing and how long it usually takes: the last
 * few runs of the same command on the same machine (the same job title,
 * the same script, the same workflow name), and the median of enough
 * earlier passed runs. Says nothing when there are too few. Client-safe
 * and pure: the stored rows are read by lib/runs/page.ts.
 */

import { HERE } from "../commands/types";
import type { JobState } from "../jobs/types";
import { durationText } from "./format";
import { commandWhere, isCommandStage, jobWhere, scriptWhere } from "./steps";
import type { RunState } from "./types";

export interface HistoryRow {
  /** The run's RunView id */
  runId: string;
  state: RunState;
  /** When it was asked for (the list's time) */
  at: number;
  /** When it began running; null: not stored */
  ranFrom: number | null;
  endedAt: number | null;
  /** Where it stands, from the step model */
  where: string;
  /** Its own name among the others, when it has one ("#127") */
  label?: string;
}

export interface EarlierRun {
  runId: string;
  state: RunState;
  startedAt: number;
  durationMs: number | null;
  where: string;
  /** "#127", for runs that are numbered (a pipeline's) */
  label?: string;
}

export interface UsualTime {
  ms: number;
  /** How many runs it was taken from */
  n: number;
}

const ranFor = (r: HistoryRow): number | null =>
  r.ranFrom !== null && r.endedAt !== null && r.endedAt >= r.ranFrom
    ? r.endedAt - r.ranFrom
    : null;

/** The newest few others, newest first */
export function earlierRuns(
  rows: readonly HistoryRow[],
  current: string,
  max = 5
): EarlierRun[] {
  return rows
    .filter((r) => r.runId !== current)
    .sort((a, b) => b.at - a.at)
    .slice(0, max)
    .map((r) => ({
      runId: r.runId,
      state: r.state,
      startedAt: r.at,
      durationMs: ranFor(r),
      where: r.where,
      ...(r.label ? { label: r.label } : {}),
    }));
}

/**
 * The median running time of the most recent passed runs (at most `take`),
 * to the second, the lower middle for an even count; null under `min`
 */
export function usualTime(
  rows: readonly HistoryRow[],
  { min = 3, take = 10 }: { min?: number; take?: number } = {}
): UsualTime | null {
  const times = rows
    .filter((r) => r.state === "passed")
    .sort((a, b) => b.at - a.at)
    .map(ranFor)
    .filter((ms): ms is number => ms !== null)
    .slice(0, take)
    .sort((a, b) => a - b);
  if (times.length < min) return null;
  const mid = times[Math.floor((times.length - 1) / 2)];
  return { ms: Math.round(mid / 1000) * 1000, n: times.length };
}

/** "Usually takes 2m 10s on Mac Studio", or without a machine */
export function usualText(u: UsualTime, machineName: string | null): string {
  const t = durationText(u.ms);
  return machineName
    ? `Usually takes ${t} on ${machineName}`
    : `Usually takes ${t}`;
}

/** The short form beside "Earlier runs" */
export const usualShort = (u: UsualTime) => `Usually ${durationText(u.ms)}`;

const JOB_RUN_STATE: Record<JobState, RunState> = {
  queued: "queued",
  sending: "running",
  running: "running",
  waiting: "waiting",
  done: "passed",
  failed: "failed",
  stopped: "cancelled",
};

/** A machine_jobs row of a command run, as read for its earlier runs */
export interface CommandHistorySource {
  id: string;
  title: string;
  state: JobState;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  end_reason: string | null;
  end_stage: string | null;
  machine_id: string;
}

export function commandHistoryRow(
  row: CommandHistorySource,
  machineName: string
): HistoryRow {
  const stage =
    row.state === "queued"
      ? "queue"
      : isCommandStage(row.end_stage)
        ? row.end_stage
        : row.started_at
          ? "run"
          : null;
  return {
    runId: `command:${row.id}`,
    state: JOB_RUN_STATE[row.state],
    at: row.created_at,
    ranFrom: row.started_at,
    endedAt: row.ended_at,
    where: commandWhere(
      {
        state: row.state,
        endReason: row.end_reason,
        machineId: row.machine_id || HERE,
        machineName,
        offline: false,
        title: row.title,
        startedAt: row.started_at,
      },
      stage
    ),
  };
}

/** A machine_jobs row of a job */
export interface JobHistorySource {
  id: string;
  state: JobState;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  changed: string | null;
}

export function jobHistoryRow(
  row: JobHistorySource,
  machineName: string
): HistoryRow {
  let changed = null;
  try {
    changed = row.changed ? JSON.parse(row.changed) : null;
  } catch {
    changed = null;
  }
  return {
    runId: `job:${row.id}`,
    state: JOB_RUN_STATE[row.state],
    at: row.created_at,
    // A job's start is when it began to work once it has
    ranFrom: row.started_at,
    endedAt: row.ended_at,
    where: jobWhere(
      { state: row.state, machineName, changed },
      // Earlier failed jobs: the stage isn't read again for each
      { columns: [] }
    ),
  };
}

/** A script_runs row */
export interface ScriptHistorySource {
  id: string;
  status: "running" | "passed" | "failed" | "stopped";
  exit_code: number | null;
  started_at: number;
  finished_at: number | null;
}

const SCRIPT_STATE: Record<ScriptHistorySource["status"], RunState> = {
  running: "running",
  passed: "passed",
  failed: "failed",
  stopped: "cancelled",
};

export function scriptHistoryRow(row: ScriptHistorySource): HistoryRow {
  const state = SCRIPT_STATE[row.status] ?? "cancelled";
  return {
    runId: `script:${row.id}`,
    state,
    at: row.started_at,
    ranFrom: row.started_at,
    endedAt: row.finished_at,
    where: scriptWhere({ state, exitCode: row.exit_code }),
  };
}
