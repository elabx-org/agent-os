import { test } from "node:test";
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

test("migration 98 numbers the to-dos there are per project, oldest first", () => {
  const db = new Database(":memory:");
  createSchema(db);
  quietly(() => runMigrations(db));
  // As they were before 98: no numbers yet
  db.exec(`DELETE FROM _migrations WHERE id = 98`);
  db.exec(`DELETE FROM todo_counters`);
  const add = db.prepare(
    `INSERT INTO todos (id, title, project_name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  );
  add.run("t3", "c", "Harbor", 3, 3);
  add.run("t1", "a", "Harbor", 1, 1);
  add.run("t2", "b", "harbor", 2, 2);
  add.run("t4", "d", null, 4, 4);
  add.run("t5", "e", "Quay", 5, 5);
  quietly(() => runMigrations(db));
  const numbers = Object.fromEntries(
    (
      db.prepare(`SELECT id, number FROM todos`).all() as {
        id: string;
        number: number;
      }[]
    ).map((r) => [r.id, r.number])
  );
  assert.deepEqual(numbers, { t1: 1, t2: 2, t3: 3, t4: 1, t5: 1 });
  assert.deepEqual(
    db.prepare(`SELECT scope, last FROM todo_counters ORDER BY scope`).all(),
    [
      { scope: "", last: 1 },
      { scope: "harbor", last: 3 },
      { scope: "quay", last: 1 },
    ]
  );
  const t = db.prepare(`SELECT priority, due FROM todos WHERE id = 't1'`).get();
  assert.deepEqual(t, { priority: "none", due: null });
});
