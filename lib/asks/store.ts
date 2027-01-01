/**
 * Labs' Research and Compare models, tables ask_runs and ask_legs
 * (migration 102). A comparison's pick and reveal are set once, each with
 * a compare-and-set on revealed_at. A queued
 * run is claimed with a compare-and-set on its state before its chat is
 * started, so two passes never start it twice. Server only.
 */

import { randomBytes } from "crypto";
import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import {
  ASK_DEPTHS,
  ASK_KINDS,
  ASK_STATES,
  type AskDepth,
  type AskKind,
  type AskLeg,
  type AskRun,
  type AskState,
} from "./types";

interface RunRow {
  id: string;
  kind: string;
  question: string;
  depth: string;
  state: string;
  error: string | null;
  pick: number | null;
  shown_order: string | null;
  revealed_at: number | null;
  folder: string;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  notified_at: number | null;
}

interface LegRow {
  run_id: string;
  n: number;
  agent: string;
  model: string | null;
  session_id: string | null;
  state: string;
  answer: string | null;
  sources: number;
  question: string | null;
  error: string | null;
  started_at: number | null;
  ended_at: number | null;
}

const oneOf = <T extends string>(list: readonly T[], v: string, or: T): T =>
  (list as readonly string[]).includes(v) ? (v as T) : or;

const legOf = (r: LegRow): AskLeg => ({
  runId: r.run_id,
  n: r.n,
  agent: r.agent,
  model: r.model,
  sessionId: r.session_id,
  state: oneOf(ASK_STATES, r.state, "failed"),
  answer: r.answer,
  sources: r.sources ?? 0,
  question: r.question,
  error: r.error,
  startedAt: r.started_at,
  endedAt: r.ended_at,
});

const runOf = (r: RunRow, legs: AskLeg[]): AskRun => ({
  id: r.id,
  kind: oneOf<AskKind>(ASK_KINDS, r.kind, "research"),
  question: r.question,
  depth: oneOf<AskDepth>(ASK_DEPTHS, r.depth, "quick"),
  state: oneOf<AskState>(ASK_STATES, r.state, "failed"),
  error: r.error,
  pick: r.pick,
  shownOrder: r.shown_order,
  revealedAt: r.revealed_at,
  folder: r.folder,
  createdAt: r.created_at,
  startedAt: r.started_at,
  endedAt: r.ended_at,
  notifiedAt: r.notified_at,
  legs,
});

export const newAskId = () => `ask_${randomBytes(6).toString("hex")}`;

export interface LegChange {
  session_id?: string | null;
  state?: AskState;
  answer?: string | null;
  sources?: number;
  question?: string | null;
  error?: string | null;
  started_at?: number | null;
  ended_at?: number | null;
}

export interface RunChange {
  state?: AskState;
  error?: string | null;
  started_at?: number | null;
  ended_at?: number | null;
  notified_at?: number | null;
}

const LEG_COLUMNS = new Set([
  "session_id",
  "state",
  "answer",
  "sources",
  "question",
  "error",
  "started_at",
  "ended_at",
]);
const RUN_COLUMNS = new Set([
  "state",
  "error",
  "started_at",
  "ended_at",
  "notified_at",
]);

function setClause(
  change: Record<string, unknown>,
  allowed: Set<string>
): { sql: string; values: unknown[] } | null {
  const keys = Object.keys(change).filter(
    (k) => allowed.has(k) && change[k] !== undefined
  );
  if (keys.length === 0) return null;
  return {
    sql: keys.map((k) => `${k} = ?`).join(", "),
    values: keys.map((k) => change[k]),
  };
}

export function askStore(db: Database.Database = getDb()) {
  const legsOf = (id: string) =>
    (
      db
        .prepare(`SELECT * FROM ask_legs WHERE run_id = ? ORDER BY n`)
        .all(id) as LegRow[]
    ).map(legOf);
  const withLegs = (rows: RunRow[]) => rows.map((r) => runOf(r, legsOf(r.id)));

  return {
    insert(input: {
      id: string;
      kind: AskKind;
      question: string;
      depth: AskDepth;
      folder: string;
      legs: { agent: string; model: string | null }[];
      /** Compare: the order the legs are shown in */
      shownOrder?: number[] | null;
      now: number;
    }): AskRun {
      db.transaction(() => {
        db.prepare(
          `INSERT INTO ask_runs (id, kind, question, depth, state, shown_order, folder, created_at)
           VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)`
        ).run(
          input.id,
          input.kind,
          input.question,
          input.depth,
          input.shownOrder ? JSON.stringify(input.shownOrder) : null,
          input.folder,
          input.now
        );
        const leg = db.prepare(
          `INSERT INTO ask_legs (run_id, n, agent, model, state) VALUES (?, ?, ?, ?, 'queued')`
        );
        input.legs.forEach((l, n) => leg.run(input.id, n, l.agent, l.model));
      })();
      return this.get(input.id)!;
    },

    get(id: string): AskRun | null {
      const row = db.prepare(`SELECT * FROM ask_runs WHERE id = ?`).get(id) as
        | RunRow
        | undefined;
      return row ? runOf(row, legsOf(row.id)) : null;
    },

    /** Newest first */
    list(limit = 200): AskRun[] {
      return withLegs(
        db
          .prepare(
            `SELECT * FROM ask_runs ORDER BY created_at DESC, rowid DESC LIMIT ?`
          )
          .all(limit) as RunRow[]
      );
    },

    /** Runs in these states, oldest first */
    inStates(states: AskState[]): AskRun[] {
      if (states.length === 0) return [];
      return withLegs(
        db
          .prepare(
            `SELECT * FROM ask_runs WHERE state IN (${states.map(() => "?").join(", ")})
             ORDER BY created_at ASC, rowid ASC`
          )
          .all(...states) as RunRow[]
      );
    },

    /** How many runs are in these states: the loop's cheap look */
    count(states: AskState[]): number {
      if (states.length === 0) return 0;
      return (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM ask_runs WHERE state IN (${states.map(() => "?").join(", ")})`
          )
          .get(...states) as { n: number }
      ).n;
    },

    /** Moves a run from one state to another; false when it wasn't in `from` */
    claim(id: string, from: AskState, change: RunChange): boolean {
      const set = setClause({ ...change }, RUN_COLUMNS);
      if (!set) return false;
      return (
        db
          .prepare(`UPDATE ask_runs SET ${set.sql} WHERE id = ? AND state = ?`)
          .run(...set.values, id, from).changes > 0
      );
    },

    updateRun(id: string, change: RunChange): void {
      const set = setClause({ ...change }, RUN_COLUMNS);
      if (!set) return;
      db.prepare(`UPDATE ask_runs SET ${set.sql} WHERE id = ?`).run(
        ...set.values,
        id
      );
    },

    updateLeg(id: string, n: number, change: LegChange): void {
      const set = setClause({ ...change }, LEG_COLUMNS);
      if (!set) return;
      db.prepare(
        `UPDATE ask_legs SET ${set.sql} WHERE run_id = ? AND n = ?`
      ).run(...set.values, id, n);
    },

    /**
     * A comparison's pick (a leg number, or null to show the names only),
     * once: false when its names were already shown
     */
    reveal(id: string, pick: number | null, now: number): boolean {
      return (
        db
          .prepare(
            `UPDATE ask_runs SET pick = ?, revealed_at = ?
             WHERE id = ? AND kind = 'compare' AND revealed_at IS NULL`
          )
          .run(pick, now, id).changes > 0
      );
    },

    /** Every comparison with a pick, for the tally */
    picked(limit = 1000): AskRun[] {
      return withLegs(
        db
          .prepare(
            `SELECT * FROM ask_runs WHERE kind = 'compare' AND pick IS NOT NULL
             ORDER BY created_at DESC LIMIT ?`
          )
          .all(limit) as RunRow[]
      );
    },

    remove(id: string): void {
      db.transaction(() => {
        db.prepare(`DELETE FROM ask_legs WHERE run_id = ?`).run(id);
        db.prepare(`DELETE FROM ask_runs WHERE id = ?`).run(id);
      })();
    },

    /** Ended runs not told yet, ended after `since` */
    untold(since: number): AskRun[] {
      return withLegs(
        db
          .prepare(
            `SELECT * FROM ask_runs WHERE state IN ('done', 'failed', 'stopped')
             AND notified_at IS NULL AND ended_at > ?`
          )
          .all(since) as RunRow[]
      );
    },

    /** Claims a run's notice once; false when something else told it */
    claimNotice(id: string, now: number): boolean {
      return (
        db
          .prepare(
            `UPDATE ask_runs SET notified_at = ? WHERE id = ? AND notified_at IS NULL`
          )
          .run(now, id).changes > 0
      );
    },
  };
}

export type AskStore = ReturnType<typeof askStore>;
