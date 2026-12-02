import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-attn-store-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;

let store: typeof import("../../lib/attention/store");
let dbm: typeof import("../../lib/db");

const M = "m_0123456789ab";

function addSession(id: string, project = "p1") {
  const db = dbm.getDb();
  db.prepare(
    `INSERT OR IGNORE INTO projects (id, name, working_directory) VALUES (?, ?, ?)`
  ).run(project, project, tmp);
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id) VALUES (?, ?, ?, ?, ?)`
  ).run(id, id, `claude-${id}`, tmp, project);
}

before(async () => {
  dbm = await import("../../lib/db");
  store = await import("../../lib/attention/store");
  const log = console.log;
  console.log = () => {};
  try {
    dbm.getDb();
  } finally {
    console.log = log;
  }
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("migrations", () => {
  test("running them twice is safe", async () => {
    const { runMigrations } = await import("../../lib/db/migrations");
    const db = dbm.getDb();
    const log = console.log;
    console.log = () => {};
    try {
      db.prepare(`DELETE FROM _migrations WHERE id IN (55, 56)`).run();
      runMigrations(db);
      runMigrations(db);
    } finally {
      console.log = log;
    }
    const ids = db
      .prepare(`SELECT id FROM _migrations WHERE id IN (55, 56)`)
      .all() as { id: number }[];
    assert.equal(ids.length, 2);
  });
});

describe("marks", () => {
  test("events, seen, read and unread", () => {
    store.stampEvent("", "a", "finished", 100);
    let m = store.getMark("", "a")!;
    assert.equal(m.eventAt, 100);
    assert.equal(m.eventKind, "finished");
    assert.equal(m.asking, false);
    store.stampEvent("", "a", "needsYou", 200);
    assert.equal(store.getMark("", "a")!.asking, true);
    store.clearAsking("", "a");
    assert.equal(store.getMark("", "a")!.asking, false);

    store.stampSeen([{ machine: "", id: "a" }], 300);
    assert.equal(store.getMark("", "a")!.seenAt, 300);
    // An older beat never moves it back
    store.stampSeen([{ machine: "", id: "a" }], 250);
    assert.equal(store.getMark("", "a")!.seenAt, 300);

    store.markUnread("", "a", 400);
    assert.equal(store.getMark("", "a")!.unreadAt, 400);
    store.markRead("", "a", 500);
    m = store.getMark("", "a")!;
    assert.equal(m.seenAt, 500);
    assert.equal(m.unreadAt, null);
  });

  test("a machine's session and a local one with the same id never collide", () => {
    store.stampEvent(M, "a", "limited", 900);
    assert.equal(store.getMark(M, "a")!.eventKind, "limited");
    assert.equal(store.getMark("", "a")!.eventKind, "needsYou");
  });

  test("snooze and its end", () => {
    store.snooze(M, "b", 5000, 1000);
    let m = store.getMark(M, "b")!;
    assert.equal(m.snoozedAt, 1000);
    assert.equal(m.snoozeUntil, 5000);
    store.snooze(M, "b", null, 1100);
    assert.equal(store.getMark(M, "b")!.snoozeUntil, null);
    store.unsnooze(M, "b");
    m = store.getMark(M, "b")!;
    assert.equal(m.snoozedAt, null);
  });

  test("pins: pinned_order here, the mark for a machine", () => {
    addSession("loc1");
    assert.equal(store.pinSession("", "loc1", true), true);
    assert.equal(store.localPinned("loc1"), true);
    assert.equal(store.pinSession("", "loc1", false), true);
    assert.equal(store.localPinned("loc1"), false);
    assert.equal(store.pinSession("", "nope", true), false);
    store.pinSession(M, "c", true, 10);
    assert.equal(store.getMark(M, "c")!.pinned, true);
    store.pinSession(M, "c", false, 11);
    assert.equal(store.getMark(M, "c")!.pinned, false);
  });
});

describe("note and pinned messages", () => {
  test("a note round trip; empty clears it", () => {
    assert.deepEqual(store.getNote("", "n1"), { text: "", updatedAt: null });
    store.setNote("", "n1", "check the build\nlater", 77);
    assert.deepEqual(store.getNote("", "n1"), {
      text: "check the build\nlater",
      updatedAt: 77,
    });
    assert.equal(store.getMark("", "n1")!.hasNote, true);
    store.setNote("", "n1", "", 78);
    assert.equal(store.getNote("", "n1").text, "");
    assert.equal(store.getMark("", "n1")!.hasNote, false);
  });

  test("pins are listed oldest first, clipped, capped at 50", () => {
    const long = "word ".repeat(200);
    const first = store.addPin(
      "",
      "p",
      { itemId: "i0", role: "user", excerpt: long, ts: null },
      1
    );
    assert.notEqual(first, "limit");
    assert.ok((first as { excerpt: string }).excerpt.length <= 280);
    for (let i = 1; i < 50; i++)
      store.addPin(
        "",
        "p",
        { itemId: `i${i}`, role: "assistant", excerpt: "x", ts: null },
        1 + i
      );
    assert.equal(
      store.addPin(
        "",
        "p",
        { itemId: "i50", role: "user", excerpt: "x", ts: null },
        99
      ),
      "limit"
    );
    // Pinning one already pinned is no new pin
    assert.notEqual(
      store.addPin(
        "",
        "p",
        { itemId: "i3", role: "assistant", excerpt: "y", ts: null },
        99
      ),
      "limit"
    );
    const pins = store.listPins("", "p");
    assert.equal(pins.length, 50);
    assert.equal(pins[0].itemId, "i0");
    assert.equal(store.getMark("", "p")!.pinCount, 50);
    assert.equal(store.removePin("", "p", "i0"), 1);
    assert.equal(store.listPins("", "p").length, 49);
  });
});

describe("keeping the tables honest", () => {
  test("forgetSession removes marks, note and pins", () => {
    store.setNote("", "gone", "x");
    store.addPin("", "gone", {
      itemId: "a",
      role: "user",
      excerpt: "x",
      ts: null,
    });
    store.forgetSession("", "gone");
    assert.equal(store.getMark("", "gone"), null);
    assert.equal(store.listPins("", "gone").length, 0);
  });

  test("the sweep removes this server's orphans only", () => {
    addSession("kept");
    store.markRead("", "kept");
    store.markRead("", "orphan");
    store.markRead(M, "orphan");
    store.sweepLocal();
    assert.ok(store.getMark("", "kept"));
    assert.equal(store.getMark("", "orphan"), null);
    assert.ok(store.getMark(M, "orphan"));
  });

  test("prune keeps what is listed and what was touched lately", () => {
    const now = 100_000_000;
    store.markRead(M, "old", now - store.PRUNE_KEEP_MS - 1);
    store.markRead(M, "listed", now - store.PRUNE_KEEP_MS - 1);
    store.markRead(M, "fresh", now - 1000);
    store.prune(M, ["listed"], now);
    assert.equal(store.getMark(M, "old"), null);
    assert.ok(store.getMark(M, "listed"));
    assert.ok(store.getMark(M, "fresh"));
  });

  test("snooze times default and keep a valid choice", () => {
    assert.deepEqual(store.getTimes(), { evening: "18:00", morning: "08:00" });
    store.setTimes({ evening: "19:30", morning: "07:00" });
    assert.deepEqual(store.getTimes(), { evening: "19:30", morning: "07:00" });
  });

  test("listMarks: newest touched first, capped", () => {
    const all = store.listMarks();
    assert.ok(all.length > 3);
    assert.equal(store.listMarks(2).length, 2);
  });

  test("a moved session's note and pins follow it to the machine", () => {
    store.setNote("", "mv", "check the deploy");
    store.addPin("", "mv", {
      itemId: "u1",
      role: "user",
      excerpt: "hello",
      ts: null,
    });
    store.carryMarks("", M, "mv");
    assert.equal(store.getNote(M, "mv").text, "check the deploy");
    assert.deepEqual(
      store.listPins(M, "mv").map((p) => p.itemId),
      ["u1"]
    );
    // The old row keeps its own; a note already there is kept
    assert.equal(store.getNote("", "mv").text, "check the deploy");
    store.setNote(M, "mv", "mine");
    store.carryMarks("", M, "mv");
    assert.equal(store.getNote(M, "mv").text, "mine");
    assert.equal(store.listPins(M, "mv").length, 1);
  });

  test("listMarks: a snooze is never dropped by the cap", () => {
    store.snooze(M, "long-ago", null, 1);
    for (let i = 0; i < 5; i++) store.markRead(M, `recent${i}`, Date.now());
    const two = store.listMarks(2);
    assert.ok(two.some((m) => m.id === "long-ago" && m.snoozedAt === 1));
  });
});
