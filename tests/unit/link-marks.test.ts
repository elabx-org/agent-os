/**
 * The owner's marks across the link (CAP_MARKS): a machine's "answered"
 * and a hub's "snoozes". Only on a sealed link, only when both sides named
 * the capability, a machine only ever touches its own id, and an older or
 * unproven peer leaves today's behaviour. A real hub and machine over
 * loopback (link-rig), plus the hub's handler on a real database.
 */

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocketServer } from "ws";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-link-marks-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;

import { CAP_MARKS, LINK_PATH } from "../../lib/link/protocol";
import { LinkClient } from "../../lib/link/client";
import { generateMachineKey } from "../../lib/link/keys";
import type { MachineRow } from "../../lib/link/store";
import { MACHINE_ID, listen, rig } from "./link-rig";

let flags: typeof import("../../lib/flags");
let store: typeof import("../../lib/attention/store");
let notices: typeof import("../../lib/link/notices");

before(async () => {
  const log = console.log;
  console.log = () => {};
  try {
    flags = await import("../../lib/flags");
    store = await import("../../lib/attention/store");
    notices = await import("../../lib/link/notices");
    (await import("../../lib/db")).getDb();
  } finally {
    console.log = log;
  }
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`never ${what}`);
    await wait(20);
  }
}

type Rig = Awaited<ReturnType<typeof rig>>;

/** The hub's view of the machine's hello: as if it had not named marks1 */
function forgetCap(r: Rig) {
  const tunnels = (
    r.hub as unknown as { tunnels: Map<string, { caps: Set<string> }> }
  ).tunnels;
  tunnels.get(MACHINE_ID)!.caps.delete(CAP_MARKS);
}

/** Sends a raw frame from the machine, past the client's own checks */
function rawSend(c: LinkClient, frame: object) {
  const ws = (c as unknown as { ws: { send: (data: string) => void } }).ws;
  ws.send(JSON.stringify(frame));
}

describe("answered: machine to hub", () => {
  test("both sides name marks1 on a sealed link", async () => {
    const r = await rig({ sealed: true });
    try {
      const c = await r.linked();
      assert.ok(c.hubCaps.has(CAP_MARKS));
      assert.equal(c.marks, true);
      assert.equal(r.hub.hasCap(MACHINE_ID, CAP_MARKS), true);
      assert.ok(
        JSON.parse(r.deps.rows.get(MACHINE_ID)!.caps!).includes(CAP_MARKS)
      );
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("reaches the hub with the tunnel's machine, whatever the frame says", async () => {
    const heard: [string, unknown][] = [];
    const r = await rig({
      sealed: true,
      deps: {
        onAnswered: (machine: MachineRow, id: unknown) =>
          heard.push([machine.id, id]),
      },
    });
    try {
      const c = await r.linked();
      assert.equal(c.answered("s-1"), true);
      rawSend(c, {
        t: "answered",
        sessionId: "s-2",
        machineId: "m_ffffffffffff",
      });
      await until(() => heard.length === 2, "two answered");
      assert.deepEqual(heard, [
        [MACHINE_ID, "s-1"],
        [MACHINE_ID, "s-2"],
      ]);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("a machine that didn't name the capability is not heard", async () => {
    const heard: unknown[] = [];
    const r = await rig({
      sealed: true,
      deps: { onAnswered: (_m: MachineRow, id: unknown) => heard.push(id) },
    });
    try {
      const c = await r.linked();
      forgetCap(r);
      rawSend(c, { t: "answered", sessionId: "s-1" });
      await wait(200);
      assert.deepEqual(heard, []);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("a link that isn't sealed never sends or hears it", async () => {
    const heard: unknown[] = [];
    const r = await rig({
      sealed: false,
      deps: { onAnswered: (_m: MachineRow, id: unknown) => heard.push(id) },
    });
    try {
      const c = await r.linked();
      assert.equal(c.marks, false);
      assert.equal(c.answered("s-1"), false);
      rawSend(c, { t: "answered", sessionId: "s-1" });
      await wait(200);
      assert.deepEqual(heard, []);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("a machine waiting for approval is not heard", async () => {
    const heard: unknown[] = [];
    const r = await rig({
      sealed: true,
      deps: { onAnswered: (_m: MachineRow, id: unknown) => heard.push(id) },
    });
    try {
      const c = r.client(r.hub.createPairingCode().code);
      c.start();
      await r.until("pending");
      assert.equal(c.answered("s-1"), false);
      rawSend(c, { t: "answered", sessionId: "s-1" });
      await wait(200);
      assert.deepEqual(heard, []);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("an approved machine removed since is not heard", async () => {
    const heard: unknown[] = [];
    const r = await rig({
      sealed: true,
      deps: { onAnswered: (_m: MachineRow, id: unknown) => heard.push(id) },
    });
    try {
      const c = await r.linked();
      r.deps.rows.get(MACHINE_ID)!.status = "pending";
      rawSend(c, { t: "answered", sessionId: "s-1" });
      await wait(200);
      assert.deepEqual(heard, []);
      c.stop();
    } finally {
      await r.close();
    }
  });
});

describe("answered: what the hub does with it", () => {
  const M = "m_0123456789ab";
  const N = "m_ba9876543210";
  const machine = { id: M };

  test("clears asking for that machine's session only", () => {
    flags.setFlags({ newLook: true });
    store.stampEvent(M, "a1", "needsYou", 1);
    store.stampEvent(N, "a1", "needsYou", 1);
    store.stampEvent("", "a1", "needsYou", 1);
    assert.equal(notices.receiveAnswered(machine, "a1", 1000), true);
    assert.equal(store.getMark(M, "a1")!.asking, false);
    assert.equal(store.getMark(N, "a1")!.asking, true);
    assert.equal(store.getMark("", "a1")!.asking, true);
  });

  test("a replay changes nothing and creates no row", () => {
    flags.setFlags({ newLook: true });
    store.stampEvent(M, "a2", "needsYou", 1);
    assert.equal(notices.receiveAnswered(machine, "a2", 2000), true);
    assert.equal(notices.receiveAnswered(machine, "a2", 2001), false);
    assert.equal(notices.receiveAnswered(machine, "never", 2002), false);
    assert.equal(store.getMark(M, "never"), null);
  });

  test("bad ids are dropped", () => {
    flags.setFlags({ newLook: true });
    for (const bad of ["../x", "a".repeat(81), 7, undefined, null, "", {}]) {
      assert.equal(notices.receiveAnswered(machine, bad, 3000), false);
    }
    assert.equal(notices.receiveAnswered({ id: "hub" }, "a1", 3000), false);
    assert.equal(notices.receiveAnswered({ id: "" }, "a1", 3000), false);
  });

  test("with the new look off nothing changes", () => {
    flags.setFlags({ newLook: true });
    store.stampEvent(M, "a3", "needsYou", 1);
    flags.setFlags({ newLook: false });
    assert.equal(notices.receiveAnswered(machine, "a3", 4000), false);
    flags.setFlags({ newLook: true });
    assert.equal(store.getMark(M, "a3")!.asking, true);
  });

  test("past 60 in a minute the rest are dropped", () => {
    flags.setFlags({ newLook: true });
    const other = { id: "m_00000000aaaa" };
    for (let i = 0; i < 60; i++) notices.receiveAnswered(other, `x${i}`, 9000);
    store.stampEvent(other.id as "m_00000000aaaa", "late", "needsYou", 1);
    assert.equal(notices.receiveAnswered(other, "late", 9001), false);
    assert.equal(store.getMark(other.id as "", "late")!.asking, true);
    // A minute on, it is heard again
    assert.equal(notices.receiveAnswered(other, "late", 70_000), true);
  });
});

describe("snoozes: hub to machine", () => {
  const LIST = [
    { sessionId: "s-1", ms: 60_000 },
    { sessionId: "s-2", ms: null },
  ];

  test("the whole list right after welcome, on a sealed link", async () => {
    const got: unknown[] = [];
    const r = await rig({ sealed: true, deps: { snoozesFor: () => LIST } });
    try {
      const c = await r.linked({ onHubSnoozes: (l) => got.push(l) });
      await until(() => got.length === 1, "the list");
      assert.deepEqual(got, [LIST]);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("changes are sent whole, a burst coalesced into one", async () => {
    const got: unknown[] = [];
    let list = LIST;
    const r = await rig({ sealed: true, deps: { snoozesFor: () => list } });
    try {
      const c = await r.linked({ onHubSnoozes: (l) => got.push(l) });
      await until(() => got.length === 1, "the first list");
      list = [];
      for (let i = 0; i < 5; i++) r.hub.tellSnoozes(MACHINE_ID, 50);
      await until(() => got.length === 2, "the second list");
      await wait(150);
      assert.deepEqual(got, [LIST, []]);
      // The same list again is the same rows (a replay is harmless)
      r.hub.tellSnoozesAll(10);
      await until(() => got.length === 3, "again");
      assert.deepEqual(got[2], []);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("not to a machine that didn't name marks1 (an older machine)", async () => {
    const got: unknown[] = [];
    const r = await rig({ sealed: true, deps: { snoozesFor: () => LIST } });
    try {
      const c = await r.linked({ onHubSnoozes: (l) => got.push(l) });
      await until(() => got.length === 1, "the list");
      forgetCap(r);
      r.hub.tellSnoozes(MACHINE_ID, 10);
      await wait(200);
      assert.equal(got.length, 1);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("an unsealed link: never sent, and the machine keeps none", async () => {
    const got: unknown[] = [];
    const r = await rig({ sealed: false, deps: { snoozesFor: () => LIST } });
    try {
      const c = await r.linked({ onHubSnoozes: (l) => got.push(l) });
      r.hub.tellSnoozes(MACHINE_ID, 10);
      await wait(200);
      // Only the clearing at welcome: a hub that can't keep it current
      assert.deepEqual(got, [[]]);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("a machine ignores snoozes from a hub that never named marks1", async () => {
    const got: unknown[] = [];
    const r = await rig({ sealed: true, deps: { snoozesFor: () => LIST } });
    try {
      const c = await r.linked({ onHubSnoozes: (l) => got.push(l) });
      await until(() => got.length === 1, "the list");
      // As from a hub whose welcome lacked it
      c.hubCaps.delete(CAP_MARKS);
      r.hub.tellSnoozes(MACHINE_ID, 10);
      await wait(200);
      assert.equal(got.length, 1);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("today's hub (no caps, no proof): cleared at welcome, a stray list ignored", async () => {
    const server = http.createServer();
    const wss = new WebSocketServer({ server, path: LINK_PATH });
    const heard: string[] = [];
    wss.on("connection", (ws) =>
      ws.on("message", (data) => {
        const frame = JSON.parse(data.toString()) as { t: string };
        heard.push(frame.t);
        if (frame.t === "hello") {
          ws.send(JSON.stringify({ t: "challenge", nonce: "n" }));
        } else if (frame.t === "proof") {
          ws.send(
            JSON.stringify({
              t: "welcome",
              machineId: MACHINE_ID,
              status: "approved",
              sha: null,
              code: "00 00",
              caps: [CAP_MARKS],
            })
          );
          ws.send(JSON.stringify({ t: "snoozes", list: LIST }));
        }
      })
    );
    const port = await listen(server);
    const got: unknown[] = [];
    let linked: () => void;
    const isLinked = new Promise<void>((done) => (linked = done));
    const c = new LinkClient({
      hubUrl: `http://127.0.0.1:${port}`,
      key: generateMachineKey(),
      name: "Mac",
      localPort: 1,
      sha: null,
      userCookie: () => "",
      onState: (s) => s.status === "linked" && linked(),
      onHubSnoozes: (l) => got.push(l),
    });
    try {
      c.start();
      await isLinked;
      await wait(150);
      assert.deepEqual(got, [[]]);
      assert.equal(c.marks, false);
      assert.equal(c.answered("s-1"), false);
      assert.ok(!heard.includes("answered"));
    } finally {
      c.stop();
      wss.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  });

  test("the hub's list is empty with the new look off", async () => {
    const { snoozesForMachine } = store;
    flags.setFlags({ newLook: true });
    store.snooze("m_0123456789ab", "z1", null, 1);
    store.snooze("m_0123456789ab", "z2", 10_000, 1);
    store.snooze("m_0123456789ab", "z3", 500, 1);
    store.snooze("m_ba9876543210", "z4", null, 1);
    const list = snoozesForMachine("m_0123456789ab", 1000);
    assert.deepEqual(
      list.sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
      [
        { sessionId: "z1", ms: null },
        { sessionId: "z2", ms: 9000 },
      ]
    );
    assert.deepEqual(snoozesForMachine("", 1000), []);
    // What lib/link/server.ts sends: the same, and [] with the flag off
    const { snoozesToTell } = await import("../../lib/attention/events");
    assert.equal(snoozesToTell("m_0123456789ab", 1000).length, 2);
    assert.deepEqual(snoozesToTell("../m", 1000), []);
    flags.setFlags({ newLook: false });
    assert.deepEqual(snoozesToTell("m_0123456789ab", 1000), []);
    flags.setFlags({ newLook: true });
  });
});
