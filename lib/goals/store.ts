/**
 * Labs' goals, table goals (migration 85). A turn is claimed with a
 * compare-and-set on what was read (state and turns_sent) and written
 * before anything is typed, so two looks never send the same turn and a
 * restart never sends one again; the owner pausing or ending it in between
 * wins. Server only.
 */

import { randomBytes } from "crypto";
import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import type { GoalFields } from "./rules";
import type { Goal, GoalState, GoalStop } from "./types";

interface Row {
  id: string;
  session_id: string;
  text: string;
  max_turns: number;
  max_ms: number;
  usage_ceiling: number;
  state: string;
  turns_sent: number;
  last_sent_at: number | null;
  resumed_at: number | null;
  started_at: number;
  ended_at: number | null;
  stop_kind: string | null;
  why: string | null;
  dismissed: number;
  updated_at: number;
}

const STATES: GoalState[] = ["active", "paused", "done", "stopped"];

function fromRow(r: Row): Goal {
  return {
    id: r.id,
    sessionId: r.session_id,
    text: r.text,
    maxTurns: r.max_turns,
    maxMs: r.max_ms,
    usageCeiling: r.usage_ceiling,
    // A state this build doesn't know never drives a chat
    state: STATES.includes(r.state as GoalState)
      ? (r.state as GoalState)
      : "stopped",
    turnsSent: r.turns_sent,
    lastSentAt: r.last_sent_at,
    resumedAt: r.resumed_at,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    stopKind: (r.stop_kind as GoalStop | null) ?? null,
    why: r.why,
    dismissed: !!r.dismissed,
    updatedAt: r.updated_at,
  };
}

const newId = () => `goal_${randomBytes(6).toString("hex")}`;

export function goalStore(db: Database.Database = getDb()) {
  const get = (id: string): Goal | null => {
    const row = db.prepare(`SELECT * FROM goals WHERE id = ?`).get(id) as
      | Row
      | undefined;
    return row ? fromRow(row) : null;
  };
  return {
    get,
    /** The chat's newest goal, unless the owner closed it */
    forSession(sessionId: string): Goal | null {
      const row = db
        .prepare(
          `SELECT * FROM goals WHERE session_id = ? AND dismissed = 0
           ORDER BY started_at DESC LIMIT 1`
        )
        .get(sessionId) as Row | undefined;
      return row ? fromRow(row) : null;
    },
    /** Its active or paused goal, if any */
    liveFor(sessionId: string): Goal | null {
      const row = db
        .prepare(
          `SELECT * FROM goals WHERE session_id = ?
             AND state IN ('active', 'paused') LIMIT 1`
        )
        .get(sessionId) as Row | undefined;
      return row ? fromRow(row) : null;
    },
    /** Every active or paused goal */
    listLive(): Goal[] {
      return (
        db
          .prepare(`SELECT * FROM goals WHERE state IN ('active', 'paused')`)
          .all() as Row[]
      ).map(fromRow);
    },
    /** A new active goal; null when the chat has one already */
    insert(fields: GoalFields, now = Date.now()): Goal | null {
      const id = newId();
      return db.transaction(() => {
        const live = db
          .prepare(
            `SELECT 1 FROM goals WHERE session_id = ?
               AND state IN ('active', 'paused')`
          )
          .get(fields.sessionId);
        if (live) return null;
        // An older result on the chat gives way to the new goal
        db.prepare(
          `UPDATE goals SET dismissed = 1 WHERE session_id = ? AND dismissed = 0`
        ).run(fields.sessionId);
        db.prepare(
          `INSERT INTO goals (id, session_id, text, max_turns, max_ms,
             usage_ceiling, state, turns_sent, started_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'active', 0, ?, ?)`
        ).run(
          id,
          fields.sessionId,
          fields.text,
          fields.maxTurns,
          fields.maxMs,
          fields.usageCeiling,
          now,
          now
        );
        return get(id);
      })();
    },
    /** Takes turn `turn`: false when the goal changed since it was read */
    claimTurn(g: Goal, turn: number, now: number): boolean {
      return (
        db
          .prepare(
            `UPDATE goals SET turns_sent = ?, last_sent_at = ?, updated_at = ?
             WHERE id = ? AND state = 'active' AND turns_sent = ?`
          )
          .run(turn, now, now, g.id, turn - 1).changes === 1
      );
    },
    /** A claimed turn that wasn't typed (the chat wasn't ready after all) */
    giveBack(g: Goal, turn: number): boolean {
      return (
        db
          .prepare(
            `UPDATE goals SET turns_sent = ?, last_sent_at = ?
             WHERE id = ? AND turns_sent = ?`
          )
          .run(turn - 1, g.lastSentAt, g.id, turn).changes === 1
      );
    },
    /** Ends it, from what was read: false when it changed since */
    end(
      g: Goal,
      state: "done" | "stopped",
      kind: GoalStop,
      why: string,
      now = Date.now()
    ): boolean {
      return (
        db
          .prepare(
            `UPDATE goals SET state = ?, stop_kind = ?, why = ?, ended_at = ?,
               updated_at = ?
             WHERE id = ? AND state = ? AND turns_sent = ?`
          )
          .run(state, kind, why, now, now, g.id, g.state, g.turnsSent)
          .changes === 1
      );
    },
    pause(g: Goal, why: string, now = Date.now()): boolean {
      return (
        db
          .prepare(
            `UPDATE goals SET state = 'paused', why = ?, updated_at = ?
             WHERE id = ? AND state = 'active' AND turns_sent = ?`
          )
          .run(why, now, g.id, g.turnsSent).changes === 1
      );
    },
    resume(g: Goal, now = Date.now()): boolean {
      return (
        db
          .prepare(
            `UPDATE goals SET state = 'active', why = NULL, resumed_at = ?,
               updated_at = ?
             WHERE id = ? AND state = 'paused'`
          )
          .run(now, now, g.id).changes === 1
      );
    },
    dismiss(g: Goal): boolean {
      return (
        db
          .prepare(
            `UPDATE goals SET dismissed = 1
             WHERE id = ? AND state IN ('done', 'stopped')`
          )
          .run(g.id).changes === 1
      );
    },
  };
}

export type GoalStore = ReturnType<typeof goalStore>;
