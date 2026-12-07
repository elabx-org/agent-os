/**
 * Pipeline triggers' records on the hub (migration 96): the owner's
 * triggers, each pipeline's runs-an-hour, and which triggered runs' ends
 * were counted. A run is claimed with a compare-and-set on busy_at (and on
 * next_at for a schedule's slot, on the waiting commit for a push or a
 * pull request) before it starts, so two passes never start it twice and a
 * restart never runs a slot again. Never written into a project. Server
 * only.
 */

import { randomBytes } from "crypto";
import { getDb } from "../db";
import type { PipelineRunRow } from "./types";
import {
  PER_HOUR_DEFAULT,
  readSpec,
  specText,
  type PendingEvent,
  type TriggerSpec,
} from "./triggers";

export interface TriggerRow {
  id: string;
  project_id: string;
  file: string;
  kind: TriggerSpec["kind"];
  spec: string;
  enabled: number;
  armed_at: number | null;
  next_at: number | null;
  wait_why: string | null;
  seen: string | null;
  primed: number;
  pending: string | null;
  busy_at: number | null;
  fired_at: number | null;
  last_run: string | null;
  failures: number;
  paused_why: string | null;
  last_line: string | null;
  poll_error: string | null;
  created_at: number;
  updated_at: number;
}

export interface Trigger {
  row: TriggerRow;
  spec: TriggerSpec | null;
  seen: Record<string, string>;
  pending: PendingEvent[];
}

export const newTriggerId = () => `tr_${randomBytes(6).toString("hex")}`;

function json<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return (JSON.parse(raw) as T) ?? fallback;
  } catch {
    return fallback;
  }
}

function read(row: TriggerRow): Trigger {
  const seen = json<Record<string, string>>(row.seen, {});
  const pending = json<PendingEvent[]>(row.pending, []);
  return {
    row,
    spec: readSpec(row.kind, row.spec),
    seen: seen && typeof seen === "object" && !Array.isArray(seen) ? seen : {},
    pending: Array.isArray(pending) ? pending : [],
  };
}

export function triggerById(id: string): Trigger | null {
  const row = getDb()
    .prepare(`SELECT * FROM pipeline_triggers WHERE id = ?`)
    .get(id) as TriggerRow | undefined;
  return row ? read(row) : null;
}

export function triggersOf(projectId: string, file: string): Trigger[] {
  return (
    getDb()
      .prepare(
        `SELECT * FROM pipeline_triggers WHERE project_id = ? AND file = ? ORDER BY created_at, id`
      )
      .all(projectId, file) as TriggerRow[]
  ).map(read);
}

export function enabledTriggers(): Trigger[] {
  return (
    getDb()
      .prepare(
        `SELECT * FROM pipeline_triggers WHERE enabled = 1 ORDER BY created_at, id`
      )
      .all() as TriggerRow[]
  ).map(read);
}

export function insertTrigger(t: {
  projectId: string;
  file: string;
  spec: TriggerSpec;
  enabled: boolean;
  nextAt: number | null;
  now: number;
}): Trigger {
  const id = newTriggerId();
  getDb()
    .prepare(
      `INSERT INTO pipeline_triggers (id, project_id, file, kind, spec, enabled,
         armed_at, next_at, primed, failures, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`
    )
    .run(
      id,
      t.projectId,
      t.file,
      t.spec.kind,
      specText(t.spec),
      t.enabled ? 1 : 0,
      t.enabled ? t.now : null,
      t.nextAt,
      t.now,
      t.now
    );
  return triggerById(id)!;
}

/**
 * Turned on (or changed while on): a fresh start. Failures and the pause
 * are cleared, nothing waits, and the next look at the remote only records
 * what is there
 */
export function armTrigger(
  id: string,
  spec: TriggerSpec,
  nextAt: number | null,
  now: number
): void {
  getDb()
    .prepare(
      `UPDATE pipeline_triggers SET kind = ?, spec = ?, enabled = 1, armed_at = ?,
         next_at = ?, wait_why = NULL, seen = NULL, primed = 0, pending = NULL,
         failures = 0, paused_why = NULL, poll_error = NULL, updated_at = ?
       WHERE id = ?`
    )
    .run(spec.kind, specText(spec), now, nextAt, now, id);
}

/** Turned off by the owner: nothing waits; a pause's reason goes */
export function disarmTrigger(
  id: string,
  spec: TriggerSpec,
  now: number
): void {
  getDb()
    .prepare(
      `UPDATE pipeline_triggers SET kind = ?, spec = ?, enabled = 0, next_at = NULL,
         wait_why = NULL, pending = NULL, paused_why = NULL, updated_at = ?
       WHERE id = ?`
    )
    .run(spec.kind, specText(spec), now, id);
}

export function deleteTrigger(id: string): boolean {
  return (
    getDb().prepare(`DELETE FROM pipeline_triggers WHERE id = ?`).run(id)
      .changes > 0
  );
}

/** What a look at the remote found */
export function setSeen(
  id: string,
  seen: Record<string, string>,
  pending: readonly PendingEvent[],
  pollError: string | null,
  now: number
): void {
  getDb()
    .prepare(
      `UPDATE pipeline_triggers SET seen = ?, primed = 1, pending = ?, poll_error = ?, updated_at = ?
       WHERE id = ? AND enabled = 1`
    )
    .run(
      JSON.stringify(seen),
      pending.length ? JSON.stringify(pending) : null,
      pollError,
      now,
      id
    );
}

export function setPollError(id: string, why: string | null): void {
  getDb()
    .prepare(`UPDATE pipeline_triggers SET poll_error = ? WHERE id = ?`)
    .run(why, id);
}

export function setWaiting(id: string, why: string | null, now: number): void {
  getDb()
    .prepare(
      `UPDATE pipeline_triggers SET wait_why = ?, updated_at = ? WHERE id = ?`
    )
    .run(why, now, id);
}

export function setLine(id: string, line: string, now: number): void {
  getDb()
    .prepare(
      `UPDATE pipeline_triggers SET last_line = ?, updated_at = ? WHERE id = ?`
    )
    .run(line.slice(0, 300), now, id);
}

/**
 * A schedule's slot is skipped (or moved on): the next one written, only
 * while the slot is still the one the caller saw
 */
export function moveSlot(
  id: string,
  was: number | null,
  next: number | null,
  line: string | null,
  now: number
): boolean {
  return (
    getDb()
      .prepare(
        `UPDATE pipeline_triggers SET next_at = ?, wait_why = NULL,
           last_line = COALESCE(?, last_line), updated_at = ?
         WHERE id = ? AND enabled = 1 AND next_at IS ? AND busy_at IS NULL`
      )
      .run(next, line, now, id, was).changes > 0
  );
}

/** A waiting commit is dropped (skipped), only while it is still waiting */
export function dropPending(
  id: string,
  key: string,
  sha: string,
  line: string | null,
  now: number
): boolean {
  const db = getDb();
  return db.transaction(() => {
    const t = triggerById(id);
    if (!t || !t.row.enabled || t.row.busy_at !== null) return false;
    const left = t.pending.filter((e) => !(e.key === key && e.sha === sha));
    if (left.length === t.pending.length) return false;
    db.prepare(
      `UPDATE pipeline_triggers SET pending = ?, wait_why = NULL,
         last_line = COALESCE(?, last_line), updated_at = ? WHERE id = ?`
    ).run(left.length ? JSON.stringify(left) : null, line, now, id);
    return true;
  })();
}

/**
 * Claims a start: busy, and for a schedule the next slot written first;
 * for a commit, it leaves the waiting list. False when another pass (or
 * the owner) got there first
 */
export function claim(
  id: string,
  now: number,
  what:
    | { slot: { was: number; next: number | null } }
    | { event: { key: string; sha: string } }
): boolean {
  const db = getDb();
  return db.transaction(() => {
    const t = triggerById(id);
    if (!t || !t.row.enabled || t.row.busy_at !== null) return false;
    if ("slot" in what) {
      if (t.row.next_at !== what.slot.was) return false;
      db.prepare(
        `UPDATE pipeline_triggers SET busy_at = ?, next_at = ?, wait_why = NULL, updated_at = ? WHERE id = ?`
      ).run(now, what.slot.next, now, id);
      return true;
    }
    const left = t.pending.filter(
      (e) => !(e.key === what.event.key && e.sha === what.event.sha)
    );
    if (left.length === t.pending.length) return false;
    db.prepare(
      `UPDATE pipeline_triggers SET busy_at = ?, pending = ?, wait_why = NULL, updated_at = ? WHERE id = ?`
    ).run(now, left.length ? JSON.stringify(left) : null, now, id);
    return true;
  })();
}

/** After a start: not busy, and what happened */
export function release(
  id: string,
  r: {
    ok: boolean;
    line: string;
    runId: string | null;
    now: number;
    /** The head it actually ran, when it moved on since it was seen */
    seen?: { key: string; sha: string } | null;
  }
): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare(
      `UPDATE pipeline_triggers SET busy_at = NULL, last_line = ?,
         fired_at = CASE WHEN ? THEN ? ELSE fired_at END,
         last_run = COALESCE(?, last_run), updated_at = ? WHERE id = ?`
    ).run(r.line.slice(0, 300), r.ok ? 1 : 0, r.now, r.runId, r.now, id);
    if (r.seen) {
      const t = triggerById(id);
      if (t) {
        const seen = { ...t.seen, [r.seen.key]: r.seen.sha };
        const pending = t.pending.filter(
          (e) => !(e.key === r.seen!.key && e.sha === r.seen!.sha)
        );
        db.prepare(
          `UPDATE pipeline_triggers SET seen = ?, pending = ? WHERE id = ?`
        ).run(
          JSON.stringify(seen),
          pending.length ? JSON.stringify(pending) : null,
          id
        );
      }
    }
  })();
}

/** A start cut off by a restart: not busy any more */
export function settleBusy(before: number): void {
  getDb()
    .prepare(
      `UPDATE pipeline_triggers SET busy_at = NULL WHERE busy_at IS NOT NULL AND busy_at < ?`
    )
    .run(before);
}

/** Failures in a row, and the pause when there are too many */
export function setFailures(
  id: string,
  failures: number,
  paused: string | null,
  now: number
): void {
  getDb()
    .prepare(
      `UPDATE pipeline_triggers SET failures = ?,
         enabled = CASE WHEN ? IS NULL THEN enabled ELSE 0 END,
         paused_why = COALESCE(?, paused_why),
         next_at = CASE WHEN ? IS NULL THEN next_at ELSE NULL END,
         pending = CASE WHEN ? IS NULL THEN pending ELSE NULL END,
         wait_why = CASE WHEN ? IS NULL THEN wait_why ELSE NULL END,
         updated_at = ? WHERE id = ?`
    )
    .run(failures, paused, paused, paused, paused, paused, now, id);
}

// ---- the pipeline's cap ----

export function perHourOf(projectId: string, file: string): number {
  const row = getDb()
    .prepare(
      `SELECT per_hour FROM pipeline_trigger_caps WHERE project_id = ? AND file = ?`
    )
    .get(projectId, file) as { per_hour: number } | undefined;
  return row?.per_hour ?? PER_HOUR_DEFAULT;
}

export function setPerHour(projectId: string, file: string, n: number): void {
  getDb()
    .prepare(
      `INSERT INTO pipeline_trigger_caps (project_id, file, per_hour) VALUES (?, ?, ?)
       ON CONFLICT(project_id, file) DO UPDATE SET per_hour = excluded.per_hour`
    )
    .run(projectId, file, n);
}

/** Runs its triggers started since `since` */
export function firedSince(
  projectId: string,
  file: string,
  since: number
): number {
  const { n } = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM pipeline_runs
       WHERE project_id = ? AND file = ? AND home IS NULL
         AND trigger_id IS NOT NULL AND created_at > ?`
    )
    .get(projectId, file, since) as { n: number };
  return n;
}

/** A triggered run of this pipeline still going */
export function liveTriggered(projectId: string, file: string): boolean {
  return !!getDb()
    .prepare(
      `SELECT 1 FROM pipeline_runs WHERE project_id = ? AND file = ? AND home IS NULL
         AND trigger_id IS NOT NULL AND state = 'running' LIMIT 1`
    )
    .get(projectId, file);
}

/** Triggered runs that ended and weren't counted yet, oldest first */
export function uncounted(): PipelineRunRow[] {
  return getDb()
    .prepare(
      `SELECT * FROM pipeline_runs WHERE trigger_id IS NOT NULL AND state != 'running'
         AND trigger_counted IS NULL ORDER BY created_at`
    )
    .all() as PipelineRunRow[];
}

/** Counted once: false when another pass counted it first */
export function markCounted(runId: string): boolean {
  return (
    getDb()
      .prepare(
        `UPDATE pipeline_runs SET trigger_counted = 1 WHERE id = ? AND trigger_counted IS NULL`
      )
      .run(runId).changes > 0
  );
}

/**
 * A pipeline run of this pull request's commit, newest first: a trigger's,
 * or one the owner started with "Run checks" (a source, no trigger)
 */
export function triggeredRunsOf(sha: string, limit = 5): PipelineRunRow[] {
  return getDb()
    .prepare(
      `SELECT * FROM pipeline_runs WHERE source IS NOT NULL AND source LIKE ?
         ORDER BY created_at DESC LIMIT ?`
    )
    .all(
      `%"sha":"${sha.replace(/[^0-9a-f]/g, "")}"%`,
      limit
    ) as PipelineRunRow[];
}
