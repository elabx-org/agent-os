/**
 * Phone approval, slice 0: the record of owner-only changes that will ask
 * for the owner's phone once it is set up (table approval_log, migration
 * 84). Only the kind, the plain words the owner would read, the asking
 * device's label and what the existing guard decided: never a body, a
 * secret or a chat's free text beyond the bounded template parameters.
 * Keeps the newest APPROVAL_LOG_MAX rows. Server only.
 */

import type Database from "better-sqlite3";
import { cleanParam, isActionKind, type ActionKind } from "./actions";

export const APPROVAL_LOG_MAX = 2000;
export const SUMMARY_MAX = 200;
export const DEVICE_MAX = 60;

export type ApprovalOutcome = "allowed" | "refused";

export interface ApprovalLogEntry {
  at: number;
  kind: ActionKind;
  summary: string;
  device: string | null;
  outcome: ApprovalOutcome;
}

export interface ApprovalLogRow extends ApprovalLogEntry {
  id: number;
}

/** Saves one entry and drops all but the newest APPROVAL_LOG_MAX */
export function recordApproval(
  db: Database.Database,
  entry: ApprovalLogEntry
): void {
  if (!isActionKind(entry.kind)) throw new TypeError("Unknown kind");
  if (entry.outcome !== "allowed" && entry.outcome !== "refused")
    throw new TypeError("Unknown outcome");
  const at = Number.isSafeInteger(entry.at) ? entry.at : Date.now();
  const summary = cleanParam(entry.summary, SUMMARY_MAX);
  const device = entry.device ? cleanParam(entry.device, DEVICE_MAX) : null;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO approval_log (at, kind, summary, device, outcome)
       VALUES (?, ?, ?, ?, ?)`
    ).run(at, entry.kind, summary, device || null, entry.outcome);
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
      `SELECT id, at, kind, summary, device, outcome FROM approval_log
       ORDER BY id DESC LIMIT ?`
    )
    .all(n) as ApprovalLogRow[];
}

/** How many of each kind since `since` (ms), most first */
export function approvalCounts(
  db: Database.Database,
  since: number
): { kind: ActionKind; count: number }[] {
  return (
    db
      .prepare(
        `SELECT kind, COUNT(*) AS count FROM approval_log WHERE at >= ?
         GROUP BY kind ORDER BY count DESC, kind`
      )
      .all(since) as { kind: string; count: number }[]
  ).filter((row): row is { kind: ActionKind; count: number } =>
    isActionKind(row.kind)
  );
}
