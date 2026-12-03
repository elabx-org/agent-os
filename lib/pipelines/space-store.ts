/**
 * The records of copies of the code a server holds for pipeline runs
 * (migration 81: pipeline_spaces) and which command runs work in which
 * copy (pipeline_space_steps). SQL only. Server only.
 */

import { getDb } from "../db";
import type { SpaceRecord } from "./space-wire";
import type { SpaceStepMode } from "./types";

export interface SpaceStep {
  cmd_id: string;
  space_id: string;
  mode: SpaceStepMode;
  idx: number;
  from_space: string | null;
  home: number;
}

export function spaceRecord(id: string): SpaceRecord | null {
  return (
    (getDb().prepare(`SELECT * FROM pipeline_spaces WHERE id = ?`).get(id) as
      | SpaceRecord
      | undefined) ?? null
  );
}

export function allSpaces(): SpaceRecord[] {
  return getDb()
    .prepare(`SELECT * FROM pipeline_spaces ORDER BY created_at`)
    .all() as SpaceRecord[];
}

/** Copies being made or in use here */
export function openCount(): number {
  return (
    getDb()
      .prepare(
        `SELECT COUNT(*) AS n FROM pipeline_spaces WHERE state IN ('making', 'live')`
      )
      .get() as { n: number }
  ).n;
}

export function insertSpace(
  r: Pick<SpaceRecord, "id" | "made_by" | "make_cmd" | "role" | "key"> & {
    created_at: number;
  }
): void {
  getDb()
    .prepare(
      `INSERT INTO pipeline_spaces (id, made_by, make_cmd, role, state, key, created_at)
       VALUES (?, ?, ?, ?, 'making', ?, ?)`
    )
    .run(r.id, r.made_by, r.make_cmd, r.role, r.key, r.created_at);
}

type Fields = Partial<
  Pick<
    SpaceRecord,
    | "state"
    | "cwd"
    | "repo"
    | "cache"
    | "used_at"
    | "ended_at"
    | "keep_until"
    | "bytes"
  >
>;

const COLUMNS = new Set([
  "state",
  "cwd",
  "repo",
  "cache",
  "used_at",
  "ended_at",
  "keep_until",
  "bytes",
]);

/** Sets fields; `onlyIn`: only while its state is one of these. Whether it changed */
export function setSpace(
  id: string,
  fields: Fields,
  onlyIn?: readonly SpaceRecord["state"][]
): boolean {
  const keys = Object.keys(fields).filter((k) => COLUMNS.has(k));
  if (keys.length === 0) return false;
  const where = onlyIn?.length
    ? ` AND state IN (${onlyIn.map(() => "?").join(", ")})`
    : "";
  return (
    getDb()
      .prepare(
        `UPDATE pipeline_spaces SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?${where}`
      )
      .run(
        ...keys.map((k) => (fields as Record<string, unknown>)[k] ?? null),
        id,
        ...(onlyIn ?? [])
      ).changes > 0
  );
}

export function forgetSpace(id: string): void {
  getDb().prepare(`DELETE FROM pipeline_spaces WHERE id = ?`).run(id);
}

/**
 * Takes an earlier run's kept copy for a new run, once, in one
 * transaction: the old record is gone and a live one under the new id
 * holds the same folder. false: it isn't kept (or not under this key), or
 * the new id has one already
 */
export function takeSpace(
  fromId: string,
  newId: string,
  key: string,
  now: number
): boolean {
  const db = getDb();
  return db.transaction(() => {
    if (spaceRecord(newId)) return false;
    const from = spaceRecord(fromId);
    if (
      !from ||
      from.state !== "kept" ||
      from.key !== key ||
      from.keep_until === null ||
      from.keep_until <= now
    )
      return false;
    const took =
      db
        .prepare(
          `UPDATE pipeline_spaces SET state = 'gone', ended_at = ? WHERE id = ? AND state = 'kept'`
        )
        .run(now, fromId).changes > 0;
    if (!took) return false;
    db.prepare(
      `INSERT INTO pipeline_spaces (id, made_by, make_cmd, role, state, key, cwd, repo, cache, created_at, used_at)
       VALUES (?, ?, ?, ?, 'live', ?, ?, ?, ?, ?, ?)`
    ).run(
      newId,
      from.made_by,
      from.make_cmd,
      from.role,
      from.key,
      from.cwd,
      from.repo,
      from.cache,
      now,
      now
    );
    return true;
  })();
}

export function bindStep(step: SpaceStep): void {
  getDb()
    .prepare(
      `INSERT INTO pipeline_space_steps (cmd_id, space_id, mode, idx, from_space, home)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      step.cmd_id,
      step.space_id,
      step.mode,
      step.idx,
      step.from_space,
      step.home
    );
}

/** The copy a command run works in; null: its own fresh one, as always */
export function spaceStepOf(cmdId: string): SpaceStep | null {
  return (
    (getDb()
      .prepare(`SELECT * FROM pipeline_space_steps WHERE cmd_id = ?`)
      .get(cmdId) as SpaceStep | undefined) ?? null
  );
}

/** Whether any copy or bound step was ever recorded here */
export function anySpaces(): boolean {
  return !!getDb().prepare(`SELECT 1 FROM pipeline_spaces LIMIT 1`).get();
}

/** The bound command runs of a copy, as this server's rows of `role` */
export function boundRows(
  spaceId: string,
  role: SpaceRecord["role"]
): {
  id: string;
  state: string;
  ended_at: number | null;
  keep: string | null;
  kept: string | null;
  started_at: number | null;
  log_meta: string | null;
}[] {
  return getDb()
    .prepare(
      `SELECT j.id AS id, j.state AS state, j.ended_at AS ended_at, j.keep AS keep, j.kept AS kept,
              j.started_at AS started_at, j.log_meta AS log_meta
         FROM pipeline_space_steps b
         JOIN machine_jobs j ON j.id = b.cmd_id AND j.role = ?
        WHERE b.space_id = ?`
    )
    .all(role, spaceId) as {
    id: string;
    state: string;
    ended_at: number | null;
    keep: string | null;
    kept: string | null;
    started_at: number | null;
    log_meta: string | null;
  }[];
}
