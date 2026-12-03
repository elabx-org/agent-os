/**
 * The simulator's word down the link (lib/link/sim-word.ts): a machine
 * takes it only from a hub that proved its identity on a sealed link and
 * named CAP_SIM; anything else is no word (null), and a change reaches it
 * at once through the agents frame. A real hub and machine (link-rig).
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { LinkClient } from "../../lib/link/client";
import {
  CAP_SIM,
  parseSimWord,
  sameSimWord,
  type SimWord,
} from "../../lib/link/sim-word";
import { MACHINE_ID, rig } from "./link-rig";

async function until(check: () => boolean, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`never ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

let word: SimWord = { on: true, keepMinutes: 10, most: 2 };

async function linked(
  r: Awaited<ReturnType<typeof rig>>,
  heard: (SimWord | null)[]
): Promise<LinkClient> {
  const c = r.client(r.hub.createPairingCode().code, r.key, {
    onSimWord: (w: SimWord | null) => heard.push(w),
  });
  c.start();
  await r.until("pending");
  r.hub.approve(MACHINE_ID);
  await r.until("linked");
  return c;
}

test("parseSimWord: no boolean on is no word; a bad setting is the default", () => {
  assert.deepEqual(parseSimWord({ on: true, keepMinutes: 30, most: 1 }), {
    on: true,
    keepMinutes: 30,
    most: 1,
  });
  for (const bad of [
    null,
    "on",
    [true],
    { on: "yes", keepMinutes: 10, most: 2 },
  ])
    assert.equal(parseSimWord(bad), null, JSON.stringify(bad));
  assert.deepEqual(parseSimWord({ on: true, keepMinutes: 7, most: 9 }), {
    on: true,
    keepMinutes: 10,
    most: 2,
  });
  assert.equal(sameSimWord(null, null), true);
  assert.equal(
    sameSimWord(
      { on: true, keepMinutes: 10, most: 2 },
      { on: false, keepMinutes: 10, most: 2 }
    ),
    false
  );
});

test("a proven, sealed hub's welcome carries the word; the agents frame changes it", async () => {
  const r = await rig({ sealed: true, deps: { simFor: () => word } });
  const heard: (SimWord | null)[] = [];
  try {
    word = { on: true, keepMinutes: 10, most: 2 };
    const c = await linked(r, heard);
    assert.equal(r.hub.hasCap(MACHINE_ID, CAP_SIM), true);
    await until(() => c.sim?.on === true, "on");
    word = { on: false, keepMinutes: 10, most: 2 };
    r.hub.tellAgentsAll();
    await until(() => c.sim?.on === false, "off");
    assert.deepEqual(heard.at(-1), word);
    c.stop();
    await until(() => heard.at(-1) === null, "dropped to no word");
  } finally {
    await r.close();
  }
});

test("an unsealed link never carries the word", async () => {
  const r = await rig({ sealed: false, deps: { simFor: () => word } });
  const heard: (SimWord | null)[] = [];
  try {
    word = { on: true, keepMinutes: 10, most: 2 };
    const c = await linked(r, heard);
    r.hub.tellAgentsAll();
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(c.sim, null);
    assert.deepEqual(heard, []);
    c.stop();
  } finally {
    await r.close();
  }
});

test("an older hub (no simFor) leaves no word", async () => {
  const r = await rig({ sealed: true });
  const heard: (SimWord | null)[] = [];
  try {
    const c = await linked(r, heard);
    r.hub.tellAgents(MACHINE_ID);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(c.sim, null);
    c.stop();
  } finally {
    await r.close();
  }
});
