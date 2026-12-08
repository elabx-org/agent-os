/**
 * The chat browser's word down the link (lib/link/browser-word.ts): a
 * machine takes it only from a hub that proved its identity on a sealed
 * link and named CAP_BROWSER; anything else is off, and a change reaches it
 * at once through the agents frame. A machine that can't run a browser
 * never names the word, and then hears nothing. A real hub and machine
 * (link-rig).
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { LinkClient, LinkClientOptions } from "../../lib/link/client";
import { CAP_BROWSER, browserWordOf } from "../../lib/link/browser-word";
import { MACHINE_ID, rig } from "./link-rig";

async function until(check: () => boolean, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`never ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

let on = true;

async function linked(
  r: Awaited<ReturnType<typeof rig>>,
  heard: boolean[],
  extra: Partial<LinkClientOptions> = {}
): Promise<LinkClient> {
  const c = r.client(r.hub.createPairingCode().code, r.key, {
    onBrowserWord: (w: boolean) => heard.push(w),
    ...extra,
  });
  c.start();
  await r.until("pending");
  r.hub.approve(MACHINE_ID);
  await r.until("linked");
  return c;
}

test("browserWordOf: only a proven, sealed hub that named the word says on", () => {
  const all = { sealed: true, proven: true, named: true };
  assert.equal(browserWordOf(true, all), true);
  assert.equal(browserWordOf(false, all), false);
  for (const raw of ["true", 1, {}, null, undefined])
    assert.equal(browserWordOf(raw, all), false, String(raw));
  assert.equal(browserWordOf(true, { ...all, sealed: false }), false);
  assert.equal(browserWordOf(true, { ...all, proven: false }), false);
  assert.equal(browserWordOf(true, { ...all, named: false }), false);
});

test("a proven, sealed hub's welcome carries the word; the agents frame changes it", async () => {
  const r = await rig({ sealed: true, deps: { browserFor: () => on } });
  const heard: boolean[] = [];
  try {
    on = true;
    const c = await linked(r, heard);
    assert.equal(r.hub.hasCap(MACHINE_ID, CAP_BROWSER), true);
    assert.ok(c.hubCaps.has(CAP_BROWSER));
    await until(() => c.browser === true, "on");
    on = false;
    r.hub.tellAgentsAll();
    await until(() => c.browser === false, "off");
    on = true;
    r.hub.tellAgents(MACHINE_ID);
    await until(() => c.browser === true, "on again");
    c.stop();
    await until(() => heard.at(-1) === false, "dropped to off");
    assert.deepEqual(heard, [true, false, true, false]);
  } finally {
    await r.close();
  }
});

test("an unsealed link never carries the word", async () => {
  const r = await rig({ sealed: false, deps: { browserFor: () => true } });
  const heard: boolean[] = [];
  try {
    const c = await linked(r, heard);
    r.hub.tellAgentsAll();
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(c.browser, false);
    assert.deepEqual(heard, []);
    c.stop();
  } finally {
    await r.close();
  }
});

test("a machine without a browser never names the word and hears nothing", async () => {
  const r = await rig({ sealed: true, deps: { browserFor: () => true } });
  const heard: boolean[] = [];
  try {
    const c = await linked(r, heard, { browserHere: () => false });
    assert.equal(r.hub.hasCap(MACHINE_ID, CAP_BROWSER), false);
    r.hub.tellAgents(MACHINE_ID);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(c.browser, false);
    assert.deepEqual(heard, []);
    c.stop();
  } finally {
    await r.close();
  }
});

test("an older hub (no browserFor) leaves it off", async () => {
  const r = await rig({ sealed: true });
  const heard: boolean[] = [];
  try {
    const c = await linked(r, heard);
    r.hub.tellAgents(MACHINE_ID);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(c.browser, false);
    assert.deepEqual(heard, []);
    c.stop();
  } finally {
    await r.close();
  }
});
