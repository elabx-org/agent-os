/**
 * Migration 62 (snoozes a hub gave a linked machine): a table of its own,
 * keyed by hub and session, and running it twice changes nothing.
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

test("migration 62 adds hub_snoozes keyed by hub and session", () => {
  const db = new Database(":memory:");
  createSchema(db);
  quietly(() => runMigrations(db));
  const cols = db.prepare(`PRAGMA table_info(hub_snoozes)`).all() as {
    name: string;
    pk: number;
    notnull: number;
  }[];
  assert.deepEqual(
    cols.map((c) => [c.name, c.pk]),
    [
      ["hub_host", 1],
      ["session_id", 2],
      ["until", 0],
      ["received_at", 0],
    ]
  );
  assert.equal(cols.find((c) => c.name === "until")!.notnull, 0);
});

test("migration 62 run twice is a no-op", () => {
  const db = new Database(":memory:");
  createSchema(db);
  quietly(() => runMigrations(db));
  db.prepare(
    `INSERT INTO hub_snoozes (hub_host, session_id, until, received_at) VALUES ('h', 's', NULL, 1)`
  ).run();
  db.prepare(`DELETE FROM _migrations WHERE id = 62`).run();
  quietly(() => runMigrations(db));
  quietly(() => runMigrations(db));
  const rows = db.prepare(`SELECT * FROM hub_snoozes`).all();
  assert.equal(rows.length, 1);
  const ids = db.prepare(`SELECT id FROM _migrations WHERE id = 62`).all();
  assert.equal(ids.length, 1);
});
