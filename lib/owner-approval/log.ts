/**
 * Phone approval: the record of owner-only changes that ask for the
 * owner's phone (table approval_log, migration 84, widened by 88), and
 * each step of an approval. Only the kind, the plain words the owner would read, the asking
 * device's label and what the existing guard decided: never a body, a
 * secret or a chat's free text beyond the bounded template parameters.
 * Keeps the newest APPROVAL_LOG_MAX rows. Server only.
 */

import type Database from "better-sqlite3";
import { cleanParam, isActionKind, type ActionKind } from "./actions";

export const APPROVAL_LOG_MAX = 2000;
export const SUMMARY_MAX = 200;
export const DEVICE_MAX = 60;

/**
 * allowed/refused: what the owner's guard decided (slice 0). The steps of
 * an approval (slice 1, migration 88): asked (held for the phone),
 * approved (signed, with the key), denied, expired, spent (the request
 * repeated and done), and the keys and the mode: enrolled, revoked, mode;
 * and a lost-phone reset started, cancelled or done: reset (migration 90)
 */
export const APPROVAL_OUTCOMES = [
  "allowed",
  "refused",
  "asked",
  "approved",
  "denied",
  "expired",
  "spent",
  "enrolled",
  "revoked",
  "mode",
  "reset",
] as const;

export type ApprovalOutcome = (typeof APPROVAL_OUTCOMES)[number];

export interface ApprovalLogEntry {
  at: number;
  kind: ActionKind;
  summary: string;
  device: string | null;
  outcome: ApprovalOutcome;
  /** The enrolled key that signed or was enrolled, revoked */
  keyId?: string | null;
}

export interface ApprovalLogRow extends ApprovalLogEntry {
  id: number;
  keyId: string | null;
}

/** Saves one entry and drops all but the newest APPROVAL_LOG_MAX */
export function recordApproval(
  db: Database.Database,
  entry: ApprovalLogEntry
): void {
  if (!isActionKind(entry.kind)) throw new TypeError("Unknown kind");
  if (!(APPROVAL_OUTCOMES as readonly string[]).includes(entry.outcome))
    throw new TypeError("Unknown outcome");
  const keyId =
    typeof entry.keyId === "string" && /^[0-9a-f]{32}$/.test(entry.keyId)
      ? entry.keyId
      : null;
  const at = Number.isSafeInteger(entry.at) ? entry.at : Date.now();
  const summary = cleanParam(entry.summary, SUMMARY_MAX);
  const device = entry.device ? cleanParam(entry.device, DEVICE_MAX) : null;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO approval_log (at, kind, summary, device, outcome, key_id)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(at, entry.kind, summary, device || null, entry.outcome, keyId);
    db.prepare(
      `DELETE FROM approval_log WHERE id <= (
         SELECT id FROM approval_log ORDER BY id DESC LIMIT 1 OFFSET ?
       )`
    ).run(APPROVAL_LOG_MAX);
  })();
}

/** The newest entries first */
export function latestApprovals(
  db: Database.Database,
  limit = 20
): ApprovalLogRow[] {
  const n = Math.max(1, Math.min(200, Math.floor(limit) || 20));
  return db
    .prepare(
      `SELECT id, at, kind, summary, device, outcome, key_id AS keyId
       FROM approval_log ORDER BY id DESC LIMIT ?`
    )
    .all(n) as ApprovalLogRow[];
}

/**
 * How many of each kind since `since` (ms), most first: the guard's
 * answers only (allowed, refused), so one change counts once, not once per
 * step of its approval
 */
export function approvalCounts(
  db: Database.Database,
  since: number
): { kind: ActionKind; count: number }[] {
  return (
    db
      .prepare(
        `SELECT kind, COUNT(*) AS count FROM approval_log
         WHERE at >= ? AND outcome IN ('allowed', 'refused')
         GROUP BY kind ORDER BY count DESC, kind`
      )
      .all(since) as { kind: string; count: number }[]
  ).filter((row): row is { kind: ActionKind; count: number } =>
    isActionKind(row.kind)
  );
}
