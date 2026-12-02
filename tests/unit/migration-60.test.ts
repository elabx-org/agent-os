/**
 * Migration 60 (the run page): adds nullable machine_jobs columns and an
 * index, and running it twice changes nothing.
 */

import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { createSchema } from "../../lib/db/schema";
import { runMigrations } from "../../lib/db/migrations";

function quietly(fn: () => void) {
  const log = console.log;
  console.log = () => {};
  try {
    fn();
  } finally {
    console.log = log;
  }
}

const columns = (db: Database.Database) =>
  (
    db.prepare(`PRAGMA table_info(machine_jobs)`).all() as { name: string }[]
  ).map((c) => c.name);

test("migration 60 adds the run page's columns and index", () => {
  const db = new Database(":memory:");
  createSchema(db);
  quietly(() => runMigrations(db));
  const have = columns(db);
  for (const name of [
    "keep",
    "kept",
    "sent_at",
    "setup_at",
    "end_stage",
    "notified_at",
  ]) {
    assert.ok(have.includes(name), name);
  }
  const index = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_machine_jobs_kind_machine'`
    )
    .get();
  assert.ok(index);
});

test("migration 60 run twice is a no-op", () => {
  const db = new Database(":memory:");
  createSchema(db);
  quietly(() => runMigrations(db));
  const before = columns(db);
  db.prepare(`DELETE FROM _migrations WHERE id = 60`).run();
  quietly(() => runMigrations(db));
  assert.deepEqual(columns(db), before);
  const ids = (
    db.prepare(`SELECT id FROM _migrations WHERE id = 60`).all() as {
      id: number;
    }[]
  ).length;
  assert.equal(ids, 1);
});
