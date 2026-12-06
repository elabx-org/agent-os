/**
 * Phone approval: lost-phone recovery. With the mode on and the approving
 * phone gone, the owner starts a reset from any signed-in device. It grants
 * nothing while it waits: Tier A changes stay blocked exactly as before.
 * RESET_MS later, if nobody cancelled it, ask-first turns off and every
 * enrolled phone is removed, so the owner can add a new one.
 *
 * Every step is decided from stored times, never a timer: a server that was
 * down across the deadline completes it on its next tick. Any signed-in
 * device can cancel. The reset is exactly as strong as the browser sign-in,
 * the wait and the notices (reset-notice.ts). Pure database work: no flags,
 * no requests. Server only.
 */

import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { cleanParam, renderAction, type ActionKind } from "./actions";
import { recordApproval } from "./log";
import { getMode, revokeKey, setMode, usableKeys } from "./store";

const HOUR_MS = 60 * 60 * 1000;

/** How long a reset waits before it completes */
export const RESET_MS = 24 * HOUR_MS;
/** At most this many starts in RESET_STARTS_WINDOW_MS */
export const RESET_STARTS_MAX = 3;
export const RESET_STARTS_WINDOW_MS = 24 * HOUR_MS;
/** Finished resets are deleted this long after they started */
export const RESET_KEEP_MS = 30 * 24 * HOUR_MS;
/** What the log says did it when nobody asked: the wait ran out */
export const RESET_ACTOR = "Phone approval reset";

/**
 * The wait. AGENTOS_APPROVAL_RESET_MS (whole milliseconds, at least 1000)
 * shortens it for a test rig, honoured only with AGENTOS_APPROVAL_TEST_KEY=1
 * also set (never on by default)
 */
export function resetDurationMs(
  env: Record<string, string | undefined> = process.env
): number {
  if (env.AGENTOS_APPROVAL_TEST_KEY !== "1") return RESET_MS;
  const raw = env.AGENTOS_APPROVAL_RESET_MS;
  if (!raw || !/^\d+$/.test(raw.trim())) return RESET_MS;
  const ms = Number(raw.trim());
  return Number.isSafeInteger(ms) && ms >= 1000 && ms <= RESET_MS
    ? ms
    : RESET_MS;
}

export type ResetState = "pending" | "cancelled" | "done";

export interface ApprovalReset {
  id: string;
  startedAt: number;
  completesAt: number;
  startedBy: string | null;
  state: ResetState;
  cancelledBy: string | null;
  cancelledAt: number | null;
  doneAt: number | null;
}

interface ResetRow {
  id: string;
  started_at: number;
  completes_at: number;
  started_by: string | null;
  state: ResetState;
  cancelled_by: string | null;
  cancelled_at: number | null;
  done_at: number | null;
  notice_start_at: number | null;
  notice_half_at: number | null;
  notice_hour_at: number | null;
  notice_done_at: number | null;
}

const toReset = (r: ResetRow): ApprovalReset => ({
  id: r.id,
  startedAt: r.started_at,
  completesAt: r.completes_at,
  startedBy: r.started_by,
  state: r.state,
  cancelledBy: r.cancelled_by,
  cancelledAt: r.cancelled_at,
  doneAt: r.done_at,
});

const device = (asker: string | null | undefined) =>
  asker ? cleanParam(asker, 60) || null : null;

/** "24 hours", "1 hour", "5 minutes", "30 seconds" */
export function spanWords(ms: number): string {
  const unit = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (ms >= HOUR_MS) return unit(Math.round(ms / HOUR_MS), "hour");
  if (ms >= 60_000) return unit(Math.round(ms / 60_000), "minute");
  return unit(Math.max(1, Math.round(ms / 1000)), "second");
}

function log(
  db: Database.Database,
  kind: ActionKind,
  at: number,
  asker: string | null,
  params: Record<string, string> = {}
): void {
  recordApproval(db, {
    at,
    kind,
    summary: renderAction({ kind, params }),
    device: asker,
    outcome: "reset",
  });
}

function pendingRow(db: Database.Database): ResetRow | null {
  return (
    (db
      .prepare(`SELECT * FROM approval_resets WHERE state = 'pending' LIMIT 1`)
      .get() as ResetRow | undefined) ?? null
  );
}

/** The reset waiting to complete, or null */
export function pendingReset(db: Database.Database): ApprovalReset | null {
  const row = pendingRow(db);
  return row ? toReset(row) : null;
}

export function getReset(
  db: Database.Database,
  id: string
): ApprovalReset | null {
  const row = db
    .prepare(`SELECT * FROM approval_resets WHERE id = ?`)
    .get(id) as ResetRow | undefined;
  return row ? toReset(row) : null;
}

/** How many resets were started in the window ending at `now` */
export function recentStarts(db: Database.Database, now: number): number {
  return (
    db
      .prepare(`SELECT COUNT(*) AS n FROM approval_resets WHERE started_at > ?`)
      .get(now - RESET_STARTS_WINDOW_MS) as { n: number }
  ).n;
}

export type StartFailure = "mode_off" | "pending" | "too_many";

/**
 * Starts a reset: only with the mode on, none already pending, and fewer
 * than RESET_STARTS_MAX started in the last RESET_STARTS_WINDOW_MS. Logged
 */
export function startReset(
  db: Database.Database,
  input: { now: number; asker?: string | null; durationMs?: number }
):
  | { ok: true; reset: ApprovalReset }
  | { ok: false; reason: StartFailure; reset?: ApprovalReset } {
  const duration = input.durationMs ?? RESET_MS;
  const asker = device(input.asker);
  return db.transaction(
    ():
      | { ok: true; reset: ApprovalReset }
      | { ok: false; reason: StartFailure; reset?: ApprovalReset } => {
      if (getMode(db) !== "on") return { ok: false, reason: "mode_off" };
      const pending = pendingReset(db);
      if (pending) return { ok: false, reason: "pending", reset: pending };
      if (recentStarts(db, input.now) >= RESET_STARTS_MAX)
        return { ok: false, reason: "too_many" };
      db.prepare(
        `DELETE FROM approval_resets WHERE state != 'pending' AND started_at < ?`
      ).run(input.now - RESET_KEEP_MS);
      const id = randomBytes(16).toString("hex");
      db.prepare(
        `INSERT INTO approval_resets (id, started_at, completes_at, started_by,
           state) VALUES (?, ?, ?, ?, 'pending')`
      ).run(id, input.now, input.now + duration, asker);
      log(db, "approval.resetStart", input.now, asker, {
        when: `in ${spanWords(duration)}`,
      });
      return { ok: true, reset: getReset(db, id) as ApprovalReset };
    }
  )();
}

/** Cancels the pending reset; null when none was pending. Logged */
export function cancelReset(
  db: Database.Database,
  input: { now: number; asker?: string | null }
): ApprovalReset | null {
  const asker = device(input.asker);
  return db.transaction((): ApprovalReset | null => {
    const row = pendingRow(db);
    if (!row) return null;
    const changed = db
      .prepare(
        `UPDATE approval_resets SET state = 'cancelled', cancelled_by = ?,
           cancelled_at = ? WHERE id = ? AND state = 'pending'`
      )
      .run(asker, input.now, row.id).changes;
    if (changed !== 1) return null;
    log(db, "approval.resetCancel", input.now, asker);
    return getReset(db, row.id);
  })();
}

/**
 * Completes the pending reset once its time has come: ask-first off, every
 * usable phone removed, each step logged. Idempotent: a reset completes
 * once, and nothing happens before completes_at. Returns it when this call
 * completed it
 */
export function completeDueReset(
  db: Database.Database,
  now: number
): ApprovalReset | null {
  return db.transaction((): ApprovalReset | null => {
    const row = pendingRow(db);
    if (!row || row.completes_at > now) return null;
    const changed = db
      .prepare(
        `UPDATE approval_resets SET state = 'done', done_at = ?,
           notice_half_at = COALESCE(notice_half_at, ?),
           notice_hour_at = COALESCE(notice_hour_at, ?)
         WHERE id = ? AND state = 'pending'`
      )
      .run(now, now, now, row.id).changes;
    if (changed !== 1) return null;
    if (getMode(db) === "on")
      setMode(db, "off", now, { keyId: null, asker: RESET_ACTOR });
    for (const key of usableKeys(db)) revokeKey(db, key.id, now, RESET_ACTOR);
    log(db, "approval.resetDone", now, RESET_ACTOR);
    return getReset(db, row.id);
  })();
}

export type ResetNotice = "start" | "half" | "hour" | "done";

/** Before completes_at, as a share of the whole wait (12 h and 1 h of 24) */
const REMINDERS = [
  { stage: "half", column: "notice_half_at", share: 12 / 24 },
  { stage: "hour", column: "notice_hour_at", share: 1 / 24 },
] as const;

/** When each reminder is due for this reset */
export function reminderTimes(
  reset: Pick<ApprovalReset, "startedAt" | "completesAt">
): { stage: "half" | "hour"; at: number; leftMs: number }[] {
  const whole = reset.completesAt - reset.startedAt;
  return REMINDERS.map((r) => {
    const leftMs = Math.round(whole * r.share);
    return { stage: r.stage, at: reset.completesAt - leftMs, leftMs };
  });
}

export interface ClaimedNotice {
  stage: ResetNotice;
  reset: ApprovalReset;
  /** How long the reset still waits, as the notice says it */
  leftMs: number;
}

/**
 * The next notice owed, marked as sent before it is sent, so each goes out
 * at most once even across a crash or two loops. Start first; then only the
 * latest reminder whose time has passed (one missed while the server was
 * down is dropped); done once a reset completed. Null when nothing is owed
 */
export function claimResetNotice(
  db: Database.Database,
  now: number
): ClaimedNotice | null {
  return db.transaction((): ClaimedNotice | null => {
    const done = db
      .prepare(
        `SELECT * FROM approval_resets WHERE state = 'done'
           AND notice_done_at IS NULL ORDER BY done_at LIMIT 1`
      )
      .get() as ResetRow | undefined;
    if (done) {
      db.prepare(
        `UPDATE approval_resets SET notice_done_at = ?,
           notice_start_at = COALESCE(notice_start_at, ?) WHERE id = ?`
      ).run(now, now, done.id);
      return { stage: "done", reset: toReset(done), leftMs: 0 };
    }
    const row = pendingRow(db);
    if (!row) return null;
    const reset = toReset(row);
    if (row.notice_start_at === null) {
      db.prepare(
        `UPDATE approval_resets SET notice_start_at = ? WHERE id = ?`
      ).run(now, row.id);
      return {
        stage: "start",
        reset,
        leftMs: row.completes_at - row.started_at,
      };
    }
    const due = reminderTimes(reset).filter(
      (r) => r.at <= now && r.at > reset.startedAt
    );
    const latest = due[due.length - 1];
    if (!latest) return null;
    const column = REMINDERS.find((r) => r.stage === latest.stage)!.column;
    if (row[column] !== null) return null;
    // The latest due, and any earlier one not sent: one notice, not a burst
    for (const r of due) {
      const c = REMINDERS.find((x) => x.stage === r.stage)!.column;
      db.prepare(
        `UPDATE approval_resets SET ${c} = ? WHERE id = ? AND ${c} IS NULL`
      ).run(now, row.id);
    }
    return { stage: latest.stage, reset, leftMs: latest.leftMs };
  })();
}

/** What the page is sent about the pending reset */
export interface ResetView {
  id: string;
  startedAt: number;
  completesAt: number;
  startedBy: string | null;
  /** Milliseconds until it completes, as the server counts them */
  leftMs: number;
}

export const resetView = (r: ApprovalReset, now: number): ResetView => ({
  id: r.id,
  startedAt: r.startedAt,
  completesAt: r.completesAt,
  startedBy: r.startedBy,
  leftMs: Math.max(0, r.completesAt - now),
});
