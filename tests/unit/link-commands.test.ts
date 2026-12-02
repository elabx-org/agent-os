/**
 * How a machine learns that its hub's chats may run commands there
 * (lib/commands): only from a hub that proved its identity on a sealed link
 * and named CAP_COMMANDS, only while agents is on, and a hub saying no
 * stops what runs. A real hub and machine over loopback (link-rig).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { CAP_COMMANDS } from "../../lib/link/protocol";
import type { LinkClient } from "../../lib/link/client";
import { MACHINE_ID, rig } from "./link-rig";

async function until(check: () => boolean, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`never ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Approved with the switches as given, then linked */
async function linkedWith(
  r: Awaited<ReturnType<typeof rig>>,
  rows: { agents: number; commands: number },
  extra: Parameters<Awaited<ReturnType<typeof rig>>["client"]>[2] = {}
): Promise<LinkClient> {
  const c = r.client(r.hub.createPairingCode().code, r.key, extra);
  c.start();
  await r.until("pending");
  const row = r.deps.rows.get(MACHINE_ID)!;
  row.agents = rows.agents;
  row.commands = rows.commands;
  r.hub.approve(MACHINE_ID);
  await r.until("linked");
  return c;
}

test("a proven hub's welcome carries commands only with agents and commands on", async () => {
  for (const [agents, commands, want] of [
    [1, 1, true],
    [1, 0, false],
    [0, 1, false],
    [0, 0, false],
  ] as const) {
    const r = await rig({ sealed: true });
    try {
      const c = await linkedWith(r, { agents, commands });
      assert.equal(c.hubProven, true);
      assert.equal(c.commands, want, `${agents}/${commands}`);
      // The machine names the cap in its hello
      assert.equal(r.hub.hasCap(MACHINE_ID, CAP_COMMANDS), true);
      c.stop();
    } finally {
      await r.close();
    }
  }
});

test("a link that isn't sealed never allows commands", async () => {
  const r = await rig({ sealed: false });
  try {
    const c = await linkedWith(r, { agents: 1, commands: 1 });
    assert.equal(c.hubProven, false);
    assert.equal(c.agents, true);
    assert.equal(c.commands, false);
    r.hub.tellAgents(MACHINE_ID);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(c.commands, false);
    c.stop();
  } finally {
    await r.close();
  }
});

test("the agents frame turns it on and off; off stops what runs, once", async () => {
  const r = await rig({ sealed: true });
  let offs = 0;
  try {
    const c = await linkedWith(
      r,
      { agents: 1, commands: 0 },
      { onCommandsOff: () => offs++ }
    );
    assert.equal(c.commands, false);
    // The welcome itself said no: that already counts as an explicit off
    const fromWelcome = offs;
    const row = r.deps.rows.get(MACHINE_ID)!;
    row.commands = 1;
    r.hub.tellAgents(MACHINE_ID);
    await until(() => c.commands, "on");
    assert.equal(offs, fromWelcome);
    row.commands = 0;
    r.hub.tellAgents(MACHINE_ID);
    await until(() => !c.commands, "off");
    assert.equal(offs, fromWelcome + 1);
    // Agents off takes commands with it
    row.commands = 1;
    r.hub.tellAgents(MACHINE_ID);
    await until(() => c.commands, "on again");
    row.agents = 0;
    r.hub.tellAgents(MACHINE_ID);
    await until(() => !c.commands, "off with agents");
    assert.equal(offs, fromWelcome + 2);
    // A link that drops says nothing about what runs
    row.agents = 1;
    r.hub.tellAgents(MACHINE_ID);
    await until(() => c.commands, "on a third time");
    const before = offs;
    c.stop();
    await until(() => c.state.status !== "linked" || !c.commands, "closed");
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(c.commands, false);
    assert.equal(offs, before);
  } finally {
    await r.close();
  }
});

test("a hub that never named the cap is never believed", async () => {
  const r = await rig({ sealed: true });
  try {
    const c = await linkedWith(r, { agents: 1, commands: 0 });
    // As from an older hub: it said nothing of commands in its welcome
    c.hubCaps.delete(CAP_COMMANDS);
    r.deps.rows.get(MACHINE_ID)!.commands = 1;
    r.hub.tellAgents(MACHINE_ID);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(c.commands, false);
    c.stop();
  } finally {
    await r.close();
  }
});

test("a machine can't turn commands on from its side", async () => {
  const r = await rig({ sealed: true });
  try {
    const c = await linkedWith(r, { agents: 1, commands: 0 });
    // The machine's own agents frame, with a field the hub doesn't take from it
    const ws = (c as unknown as { ws: { send: (data: string) => void } }).ws;
    ws.send(JSON.stringify({ t: "agents", allowed: true, commands: true }));
    await new Promise((res) => setTimeout(res, 300));
    assert.equal(r.deps.rows.get(MACHINE_ID)!.commands, 0);
    assert.equal(c.commands, false);
    c.stop();
  } finally {
    await r.close();
  }
});

test("removed by its proven hub: what runs stops; unsealed, nothing is believed", async () => {
  for (const sealed of [true, false]) {
    const r = await rig({ sealed });
    let offs = 0;
    try {
      const c = await linkedWith(
        r,
        { agents: 1, commands: 1 },
        { onCommandsOff: () => offs++ }
      );
      assert.equal(c.commands, sealed);
      const before = offs;
      r.hub.remove(MACHINE_ID);
      await until(() => c.state.status !== "linked", "cut off");
      await new Promise((res) => setTimeout(res, 100));
      assert.equal(c.commands, false);
      assert.equal(offs, sealed ? before + 1 : before, `sealed ${sealed}`);
      c.stop();
    } finally {
      await r.close();
    }
  }
});
