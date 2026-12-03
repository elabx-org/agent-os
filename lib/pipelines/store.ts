/**
 * The hub's records of saved pipelines (migration 80): runs and their
 * steps, the owner's approvals of exact versions, and which chat saved
 * which bytes through AgentOS. Nothing here is ever written into a
 * project. Server only.
 */

import { randomBytes } from "crypto";
import { getDb } from "../db";
import {
  APPROVALS_KEPT,
  RUNS_KEPT,
  WRITES_KEPT,
  type FinishReason,
  type PipelineRunRow,
  type PipelineStepRow,
} from "./types";

export const newRunId = () => `pl_${randomBytes(6).toString("hex")}`;

export type NewRun = Omit<
  PipelineRunRow,
  "number" | "state" | "end_reason" | "error" | "failed_step" | "ended_at"
>;

/**
 * A new run and its steps (reserved ones marked so), numbered after the
 * newest of the same pipeline, in one transaction
 */
export function insertRun(
  run: NewRun,
  steps: readonly { reserved: boolean }[]
): PipelineRunRow {
  const db = getDb();
  db.transaction(() => {
    const { n } = db
      .prepare(
        `SELECT COALESCE(MAX(number), 0) AS n FROM pipeline_runs WHERE project_id = ? AND file = ?`
      )
      .get(run.project_id, run.file) as { n: number };
    db.prepare(
      `INSERT INTO pipeline_runs (id, project_id, file, number, name, hash, text,
         machine_id, code_from, via, origin_session, origin_name, allowed_by,
         state, created_at, again_of)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`
    ).run(
      run.id,
      run.project_id,
      run.file,
      n + 1,
      run.name,
      run.hash,
      run.text,
      run.machine_id,
      run.code_from,
      run.via,
      run.origin_session,
      run.origin_name,
      run.allowed_by,
      run.created_at,
      run.again_of
    );
    const step = db.prepare(
      `INSERT INTO pipeline_steps (run_id, idx, state) VALUES (?, ?, ?)`
    );
    steps.forEach((s, i) =>
      step.run(run.id, i, s.reserved ? "reserved" : "waiting")
    );
    pruneRuns(run.project_id, run.file);
  })();
  return runRow(run.id)!;
}

/** The newest RUNS_KEPT ended runs of one pipeline stay; live ones always */
function pruneRuns(projectId: string, file: string): void {
  const db = getDb();
  const old = db
    .prepare(
      `SELECT id FROM pipeline_runs WHERE project_id = ? AND file = ? AND state != 'running'
       ORDER BY created_at DESC, number DESC LIMIT -1 OFFSET ?`
    )
    .all(projectId, file, RUNS_KEPT) as { id: string }[];
  const dropRun = db.prepare(`DELETE FROM pipeline_runs WHERE id = ?`);
  const dropSteps = db.prepare(`DELETE FROM pipeline_steps WHERE run_id = ?`);
  for (const { id } of old) {
    dropSteps.run(id);
    dropRun.run(id);
  }
}

export function runRow(id: string): PipelineRunRow | null {
  return (
    (getDb().prepare(`SELECT * FROM pipeline_runs WHERE id = ?`).get(id) as
      | PipelineRunRow
      | undefined) ?? null
  );
}

export function stepRows(runId: string): PipelineStepRow[] {
  return getDb()
    .prepare(`SELECT * FROM pipeline_steps WHERE run_id = ? ORDER BY idx`)
    .all(runId) as PipelineStepRow[];
}

export function liveRuns(): PipelineRunRow[] {
  return getDb()
    .prepare(
      `SELECT * FROM pipeline_runs WHERE state = 'running' ORDER BY created_at`
    )
    .all() as PipelineRunRow[];
}

/** Live runs a chat started */
export function liveRunsOf(session: string): number {
  return (
    getDb()
      .prepare(
        `SELECT COUNT(*) AS n FROM pipeline_runs WHERE state = 'running' AND via = 'chat' AND origin_session = ?`
      )
      .get(session) as { n: number }
  ).n;
}

/**
 * A step is taken to start: only once, and only while its run is live
 * (a Stop that came first wins)
 */
export function claimStep(runId: string, idx: number, now: number): boolean {
  const db = getDb();
  return db.transaction(() => {
    const live = db
      .prepare(`SELECT 1 FROM pipeline_runs WHERE id = ? AND state = 'running'`)
      .get(runId);
    if (!live) return false;
    return (
      db
        .prepare(
          `UPDATE pipeline_steps SET state = 'started', started_at = ?
           WHERE run_id = ? AND idx = ? AND state = 'waiting'`
        )
        .run(now, runId, idx).changes > 0
    );
  })();
}

export function setStepCmd(runId: string, idx: number, cmdId: string): void {
  getDb()
    .prepare(
      `UPDATE pipeline_steps SET cmd_id = ? WHERE run_id = ? AND idx = ?`
    )
    .run(cmdId, runId, idx);
}

/** Its command run was refused (the machine went off, the switch, …) */
export function refuseStep(
  runId: string,
  idx: number,
  error: string,
  now: number
): void {
  getDb()
    .prepare(
      `UPDATE pipeline_steps SET state = 'refused', error = ?, ended_at = ?
       WHERE run_id = ? AND idx = ?`
    )
    .run(error.slice(0, 500), now, runId, idx);
}

/** When a started step's command run ended, once */
export function setStepEnded(runId: string, idx: number, at: number): void {
  getDb()
    .prepare(
      `UPDATE pipeline_steps SET ended_at = ? WHERE run_id = ? AND idx = ? AND ended_at IS NULL`
    )
    .run(at, runId, idx);
}

/**
 * Ends a live run, once; the steps still waiting are marked not run. false
 * when it had ended already
 */
export function finishRun(
  id: string,
  end: {
    state: "passed" | "failed" | "cancelled";
    endReason: FinishReason;
    failedStep: number | null;
    error?: string | null;
    now: number;
  }
): boolean {
  const db = getDb();
  return db.transaction(() => {
    const changed =
      db
        .prepare(
          `UPDATE pipeline_runs SET state = ?, end_reason = ?, failed_step = ?, error = ?, ended_at = ?
           WHERE id = ? AND state = 'running'`
        )
        .run(
          end.state,
          end.endReason,
          end.failedStep,
          end.error ? end.error.slice(0, 500) : null,
          end.now,
          id
        ).changes > 0;
    if (changed) {
      db.prepare(
        `UPDATE pipeline_steps SET state = 'not_run' WHERE run_id = ? AND state = 'waiting'`
      ).run(id);
    }
    return changed;
  })();
}

/** A pipeline's runs, newest first */
export function runsOf(
  projectId: string,
  file: string,
  limit: number
): PipelineRunRow[] {
  return getDb()
    .prepare(
      `SELECT * FROM pipeline_runs WHERE project_id = ? AND file = ?
       ORDER BY created_at DESC, number DESC LIMIT ?`
    )
    .all(projectId, file, limit) as PipelineRunRow[];
}

/**
 * Every run, newest first, for the Runs list; a chat's own (started by it)
 * when `session` is given, chosen before the limit
 */
export function recentRuns(limit: number, session?: string): PipelineRunRow[] {
  if (session !== undefined)
    return getDb()
      .prepare(
        `SELECT * FROM pipeline_runs WHERE via = 'chat' AND origin_session = ?
         ORDER BY created_at DESC LIMIT ?`
      )
      .all(session, limit) as PipelineRunRow[];
  return getDb()
    .prepare(`SELECT * FROM pipeline_runs ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as PipelineRunRow[];
}

/** The steps of many runs at once, by run */
export function stepsOf(
  runIds: readonly string[]
): Map<string, PipelineStepRow[]> {
  const out = new Map<string, PipelineStepRow[]>();
  if (runIds.length === 0) return out;
  const db = getDb();
  const read = db.prepare(
    `SELECT * FROM pipeline_steps WHERE run_id = ? ORDER BY idx`
  );
  for (const id of runIds) out.set(id, read.all(id) as PipelineStepRow[]);
  return out;
}

// ---- approvals: the owner's, per exact version ----

export function isApproved(
  projectId: string,
  file: string,
  hash: string
): boolean {
  return !!getDb()
    .prepare(
      `SELECT 1 FROM pipeline_approvals WHERE project_id = ? AND file = ? AND hash = ?`
    )
    .get(projectId, file, hash);
}

/** The newest approved version of a pipeline */
export function newestApproval(
  projectId: string,
  file: string
): { hash: string; text: string; approved_at: number } | null {
  return (
    (getDb()
      .prepare(
        `SELECT hash, text, approved_at FROM pipeline_approvals WHERE project_id = ? AND file = ?
         ORDER BY approved_at DESC LIMIT 1`
      )
      .get(projectId, file) as
      | { hash: string; text: string; approved_at: number }
      | undefined) ?? null
  );
}

/** Records the owner's approval of these bytes; the newest 20 per pipeline are kept */
export function insertApproval(
  projectId: string,
  file: string,
  hash: string,
  text: string,
  now: number
): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO pipeline_approvals (project_id, file, hash, text, approved_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (project_id, file, hash) DO UPDATE SET approved_at = excluded.approved_at`
    ).run(projectId, file, hash, text, now);
    db.prepare(
      `DELETE FROM pipeline_approvals WHERE project_id = ? AND file = ? AND hash NOT IN (
         SELECT hash FROM pipeline_approvals WHERE project_id = ? AND file = ?
         ORDER BY approved_at DESC LIMIT ?)`
    ).run(projectId, file, projectId, file, APPROVALS_KEPT);
  })();
}

// ---- what chats saved through AgentOS ----

/** The chats that saved these exact bytes, newest first */
export function writersOf(
  projectId: string,
  file: string,
  hash: string
): { session_id: string; written_at: number }[] {
  return getDb()
    .prepare(
      `SELECT session_id, written_at FROM pipeline_writes
       WHERE project_id = ? AND file = ? AND hash = ? ORDER BY written_at DESC`
    )
    .all(projectId, file, hash) as { session_id: string; written_at: number }[];
}

/**
 * Made only by the chat save route, for the bytes the server just wrote;
 * the newest 50 per chat are kept
 */
export function insertWrite(
  projectId: string,
  file: string,
  hash: string,
  session: string,
  now: number
): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO pipeline_writes (project_id, file, hash, session_id, written_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (project_id, file, hash, session_id) DO UPDATE SET written_at = excluded.written_at`
    ).run(projectId, file, hash, session, now);
    db.prepare(
      `DELETE FROM pipeline_writes WHERE session_id = ? AND rowid NOT IN (
         SELECT rowid FROM pipeline_writes WHERE session_id = ?
         ORDER BY written_at DESC LIMIT ?)`
    ).run(session, session, WRITES_KEPT);
  })();
}

// ---- the command runs that are pipeline steps ----

/** Every command run that is a step of a pipeline run */
export function pipelineCommandIds(): Set<string> {
  return new Set(
    (
      getDb()
        .prepare(`SELECT cmd_id FROM pipeline_steps WHERE cmd_id IS NOT NULL`)
        .all() as { cmd_id: string }[]
    ).map((r) => r.cmd_id)
  );
}

/**
 * The newest command runs that are not a pipeline's steps, newest first:
 * the steps are left out before the limit, so many pipeline runs never
 * push a plain command run off the list. `session`: a chat's own (as
 * listCommands keeps them)
 */
export function plainCommandIds({
  session,
  limit,
}: {
  session?: string;
  limit: number;
}): string[] {
  const where = [
    "role = 'sent'",
    "kind = 'command'",
    "id NOT IN (SELECT cmd_id FROM pipeline_steps WHERE cmd_id IS NOT NULL)",
  ];
  const values: (string | number)[] = [];
  if (session !== undefined) {
    where.push("origin_session = ?", "via = 'chat'");
    values.push(session);
  }
  return (
    getDb()
      .prepare(
        `SELECT id FROM machine_jobs WHERE ${where.join(" AND ")}
         ORDER BY created_at DESC LIMIT ?`
      )
      .all(...values, limit) as { id: string }[]
  ).map((r) => r.id);
}

/** The pipeline run a command run is a step of */
export function runOfCommand(
  cmdId: string
): { run: PipelineRunRow; idx: number } | null {
  const step = getDb()
    .prepare(`SELECT run_id, idx FROM pipeline_steps WHERE cmd_id = ?`)
    .get(cmdId) as { run_id: string; idx: number } | undefined;
  if (!step) return null;
  const run = runRow(step.run_id);
  return run ? { run, idx: step.idx } : null;
}
