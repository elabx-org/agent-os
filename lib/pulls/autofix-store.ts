/**
 * Where auto-fix keeps each pull request's switch, tries and tried commits:
 * table pr_autofix (migration 82), keyed by the repository's lowercase
 * slug and the number. A try is claimed with a compare-and-set on what was
 * read (on_at and tries), so the owner turning it off mid-pass wins and a
 * commit is written as tried before anything is sent. Server only.
 */

import type Database from "better-sqlite3";
import { getDb } from "../db";
import type { AutofixRecord, AutofixState, AutofixStop } from "./autofix-rules";
import { slugKey } from "./types";

interface Row {
  repo: string;
  number: number;
  session_id: string;
  on_at: number | null;
  state: string;
  tries: number;
  tried: string;
  last_at: number | null;
  why: string | null;
  stop_kind: string | null;
  updated_at: number;
}

const STATES: readonly AutofixState[] = [
  "off",
  "on",
  "waiting_idle",
  "waiting_chat",
  "waiting_full",
  "sent",
  "fixed",
  "stopped",
];
const STOPS: readonly AutofixStop[] = [
  "three_tries",
  "merged",
  "closed",
  "owner",
  "chat_gone",
  "not_allowed",
  "send_failed",
];

function tried(text: string): string[] {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v)
      ? v.filter((s): s is string => typeof s === "string")
      : [];
  } catch {
    return [];
  }
}

function toRecord(r: Row): AutofixRecord {
  return {
    repo: r.repo,
    number: r.number,
    sessionId: r.session_id,
    onAt: r.on_at,
    state: STATES.includes(r.state as AutofixState)
      ? (r.state as AutofixState)
      : "off",
    tries: r.tries,
    tried: tried(r.tried),
    lastAt: r.last_at,
    why: r.why,
    stopKind: STOPS.includes(r.stop_kind as AutofixStop)
      ? (r.stop_kind as AutofixStop)
      : null,
    updatedAt: r.updated_at,
  };
}

// The newest 200 commits are plenty for "never twice"
const TRIED_KEEP = 200;

export function autofixStore(db: Database.Database = getDb()) {
  const get = db.prepare(
    `SELECT * FROM pr_autofix WHERE repo = ? AND number = ?`
  );
  const put = db.prepare(
    `INSERT INTO pr_autofix (repo, number, session_id, on_at, state, tries,
       tried, last_at, why, stop_kind, updated_at)
     VALUES (@repo, @number, @session_id, @on_at, @state, @tries, @tried,
       @last_at, @why, @stop_kind, @updated_at)
     ON CONFLICT(repo, number) DO UPDATE SET session_id = @session_id,
       on_at = @on_at, state = @state, tries = @tries, tried = @tried,
       last_at = @last_at, why = @why, stop_kind = @stop_kind,
       updated_at = @updated_at`
  );
  const casPut = db.prepare(
    `UPDATE pr_autofix SET session_id = @session_id, on_at = @on_at,
       state = @state, tries = @tries, tried = @tried, last_at = @last_at,
       why = @why, stop_kind = @stop_kind, updated_at = @updated_at
     WHERE repo = @repo AND number = @number AND on_at IS @was_on_at
       AND tries = @was_tries AND state = @was_state`
  );
  const on = db.prepare(`SELECT * FROM pr_autofix WHERE on_at IS NOT NULL`);
  const params = (r: AutofixRecord) => ({
    repo: slugKey(r.repo),
    number: r.number,
    session_id: r.sessionId,
    on_at: r.onAt,
    state: r.state,
    tries: r.tries,
    tried: JSON.stringify(r.tried.slice(-TRIED_KEEP)),
    last_at: r.lastAt,
    why: r.why,
    stop_kind: r.stopKind,
    updated_at: r.updatedAt,
  });
  return {
    get(repo: string, number: number): AutofixRecord | null {
      const row = get.get(slugKey(repo), number) as Row | undefined;
      return row ? toRecord(row) : null;
    },
    /** Every pull request it is on for */
    listOn(): AutofixRecord[] {
      return (on.all() as Row[]).map(toRecord);
    },
    /** Writes it as it is (the owner's switch) */
    put(r: AutofixRecord): void {
      put.run(params(r));
    },
    /**
     * Writes `next` only if the row is still what `was` read: false when
     * the owner (or another pass) changed it in between
     */
    replace(was: AutofixRecord, next: AutofixRecord): boolean {
      return (
        casPut.run({
          ...params(next),
          was_on_at: was.onAt,
          was_tries: was.tries,
          was_state: was.state,
        }).changes === 1
      );
    },
  };
}

export type AutofixStore = ReturnType<typeof autofixStore>;
