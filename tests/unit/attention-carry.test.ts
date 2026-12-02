import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-attn-carry-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;

let flags: typeof import("../../lib/flags");
let store: typeof import("../../lib/attention/store");
let events: typeof import("../../lib/attention/events");

const M = "m_0123456789ab";
const N = "m_ba9876543210";

before(async () => {
  const log = console.log;
  console.log = () => {};
  try {
    flags = await import("../../lib/flags");
    store = await import("../../lib/attention/store");
    events = await import("../../lib/attention/events");
    (await import("../../lib/db")).getDb();
  } finally {
    console.log = log;
  }
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function marked(machine: string, id: string) {
  store.setNote(machine, id, `note on ${machine || "hub"}`, 10);
  store.addPin(
    machine,
    id,
    { itemId: "i1", role: "user", excerpt: "first", ts: null },
    11
  );
  store.addPin(
    machine,
    id,
    { itemId: "i2", role: "assistant", excerpt: "second", ts: null },
    12
  );
}

const pins = (machine: string, id: string) =>
  store.listPins(machine, id).map((p) => [p.itemId, p.pinnedAt]);

describe("marks follow a session moved back to the hub", () => {
  test("a machine to hub move brings the note and pins along", () => {
    flags.setFlags({ newLook: true });
    marked(M, "back1");
    events.carryAfterMove(M, "hub", "back1");
    assert.equal(store.getNote("", "back1").text, `note on ${M}`);
    assert.deepEqual(pins("", "back1"), [
      ["i1", 11],
      ["i2", 12],
    ]);
    // The machine's rows stay, as a settled copy keeps its own
    assert.equal(store.getNote(M, "back1").text, `note on ${M}`);
  });

  test("running it twice changes nothing", () => {
    flags.setFlags({ newLook: true });
    marked(M, "back2");
    events.carryAfterMove(M, "hub", "back2");
    const once = [store.getNote("", "back2"), pins("", "back2")];
    events.carryAfterMove(M, "hub", "back2");
    assert.deepEqual([store.getNote("", "back2"), pins("", "back2")], once);
  });

  test("a note already on the hub is kept, pins there keep their time", () => {
    flags.setFlags({ newLook: true });
    store.setNote("", "back3", "mine here", 5);
    store.addPin(
      "",
      "back3",
      { itemId: "i1", role: "user", excerpt: "first", ts: null },
      3
    );
    marked(M, "back3");
    events.carryAfterMove(M, "hub", "back3");
    assert.equal(store.getNote("", "back3").text, "mine here");
    assert.deepEqual(pins("", "back3"), [
      ["i1", 3],
      ["i2", 12],
    ]);
  });

  test("between two machines the marks go to the other machine's key", () => {
    flags.setFlags({ newLook: true });
    marked(M, "mm1");
    events.carryAfterMove(M, N, "mm1");
    assert.equal(store.getNote(N, "mm1").text, `note on ${M}`);
    assert.equal(store.getNote("", "mm1").text, "");
  });

  test("with the new look off nothing is carried", () => {
    flags.setFlags({ newLook: true });
    marked(M, "off1");
    flags.setFlags({ newLook: false });
    events.carryAfterMove(M, "hub", "off1");
    assert.equal(store.getNote("", "off1").text, "");
    assert.deepEqual(pins("", "off1"), []);
  });

  test("a bad machine key or session id does nothing", () => {
    flags.setFlags({ newLook: true });
    marked(M, "bad1");
    events.carryAfterMove("m_nothex", "hub", "bad1");
    events.carryAfterMove(M, "../x", "bad1");
    events.carryAfterMove(M, "hub", "../bad1");
    assert.equal(store.getNote("", "bad1").text, "");
  });

  test("a move out of the hub is left to the hub's finish route", () => {
    flags.setFlags({ newLook: true });
    marked("", "out1");
    events.carryAfterMove("hub", M, "out1");
    events.carryAfterMove("", M, "out1");
    assert.equal(store.getNote(M, "out1").text, "");
  });
});
