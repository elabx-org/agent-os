/**
 * Someone between a linked machine and its hub. All but the key-swap test
 * use only what a link had before it was sealed, so they show the holes
 * on the older code too.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { LinkClient, type LinkState } from "../../lib/link/client";
import type { HubPin } from "../../lib/link/hub-pin";
import { generateMachineKey, type MachineKey } from "../../lib/link/keys";
import { LINK_PATH, hubProofText } from "../../lib/link/protocol";
import { linkSeal, newLinkKey, type Seal } from "../../lib/link/seal";
import { MACHINE_ID, rig } from "./link-rig";

type Rig = Awaited<ReturnType<typeof rig>>;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function approved(r: Rig) {
  const c = r.client(r.hub.createPairingCode().code);
  c.start();
  await r.until("pending");
  c.stop();
  while (r.hub.presence(MACHINE_ID) === "waiting") await sleep(10);
  r.hub.approve(MACHINE_ID);
  r.states.length = 0;
}

const bytes = (data: RawData) =>
  Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);

/** What a hook passes on: the data as it came, other data, or nothing */
type Out = Buffer | string | [Buffer | string, boolean] | null;

interface RelayHooks {
  /** What goes on to the hub, numbered from 0 */
  toHub?: (index: number, data: Buffer, isBinary: boolean) => Out;
  /** What goes on to the machine, numbered from 0 */
  fromHub?: (
    index: number,
    data: Buffer,
    isBinary: boolean,
    machine: WebSocket
  ) => Out;
}

function pass(ws: WebSocket, out: Out, isBinary: boolean) {
  if (out === null || ws.readyState !== WebSocket.OPEN) return;
  const [data, binary] = Array.isArray(out) ? out : [out, isBinary];
  ws.send(data, { binary });
}

/**
 * Something on the path to the hub: it answers the machine itself and
 * passes everything on to the real hub, as the hub's address
 */
async function relay(hubPort: number, hooks: RelayHooks = {}) {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  const host = `127.0.0.1:${port}`;
  const upstream: WebSocket[] = [];
  server.on("connection", (machine) => {
    const hub = new WebSocket(`ws://127.0.0.1:${hubPort}${LINK_PATH}`, {
      headers: { "x-forwarded-host": host },
    });
    upstream.push(hub);
    const queued: [Buffer, boolean][] = [];
    let sent = 0;
    const toHub = (data: Buffer, isBinary: boolean) =>
      pass(
        hub,
        hooks.toHub ? hooks.toHub(sent++, data, isBinary) : data,
        isBinary
      );
    machine.on("message", (data, isBinary) => {
      if (hub.readyState === WebSocket.OPEN) toHub(bytes(data), isBinary);
      else queued.push([bytes(data), isBinary]);
    });
    hub.on("open", () => {
      for (const [data, isBinary] of queued.splice(0)) toHub(data, isBinary);
    });
    let index = 0;
    hub.on("message", (data, isBinary) => {
      pass(
        machine,
        hooks.fromHub
          ? hooks.fromHub(index++, bytes(data), isBinary, machine)
          : bytes(data),
        isBinary
      );
    });
    hub.on("close", () => machine.terminate());
    machine.on("close", () => hub.terminate());
    hub.on("error", () => machine.terminate());
  });
  return {
    host,
    hubUrl: `http://${host}`,
    connections: () => upstream.length,
    close: () =>
      new Promise((resolve) => {
        for (const ws of server.clients) ws.terminate();
        for (const ws of upstream) ws.terminate();
        server.close(resolve);
      }),
  };
}

/** A machine whose local AgentOS records anything it is asked */
async function machine(hubUrl: string, key: MachineKey, pin: () => HubPin) {
  const asked: string[] = [];
  const local = http.createServer((req, res) => {
    asked.push(req.url ?? "");
    res.end("{}");
  });
  await new Promise<void>((resolve) =>
    local.listen(0, "127.0.0.1", () => resolve())
  );
  const states: LinkState[] = [];
  const client = new LinkClient({
    hubUrl,
    key,
    name: "Test Mac",
    localPort: (local.address() as AddressInfo).port,
    sha: null,
    userCookie: () => "agentos_u=proof",
    hubPin: pin,
    onHubKey: () => {},
    onState: (s) => states.push(s),
  });
  const until = async (status: string) => {
    for (let i = 0; i < 160; i++) {
      const hit = states.find((s) => s.status === status);
      if (hit) return hit;
      await sleep(25);
    }
    throw new Error(`never ${status}: ${JSON.stringify(states)}`);
  };
  return {
    client,
    asked,
    states,
    until,
    close: () => new Promise((resolve) => local.close(resolve)),
  };
}

const NONE = (): HubPin => ({ status: "none" });

/** A request the hub never sent */
function inject(ws: WebSocket) {
  ws.send(
    JSON.stringify({
      t: "req",
      id: 77,
      method: "GET",
      path: "/api/injected",
      headers: {},
      user: true,
    })
  );
  ws.send(JSON.stringify({ t: "req-end", id: 77 }));
}

test("a relay that passes the handshake through can't add a request of its own", async () => {
  const hubKey = generateMachineKey();
  const r = await rig({ deps: { hubKey: () => hubKey } });
  await approved(r);
  for (const pin of [
    NONE,
    (): HubPin => ({
      status: "pinned",
      publicKey: hubKey.publicKey,
      enforce: false,
    }),
    (): HubPin => ({
      status: "pinned",
      publicKey: hubKey.publicKey,
      enforce: true,
    }),
  ]) {
    const path = await relay(r.hubPort, {
      // After the hub's challenge and welcome: its own request
      fromHub: (index, data, _isBinary, toMachine) => {
        if (index === 1) setImmediate(() => inject(toMachine));
        return data;
      },
    });
    const m = await machine(path.hubUrl, r.key, pin);
    m.client.start();
    await sleep(400);
    assert.deepEqual(
      m.asked,
      [],
      "the machine answered a request it was sent by the relay"
    );
    m.client.stop();
    await m.close();
    await path.close();
  }
  await r.close();
});

test("a relay can't strip the hub's proof so an unpinned machine skips the seal", async () => {
  const r = await rig({ deps: { hubKey: () => generateMachineKey() } });
  await approved(r);
  const path = await relay(r.hubPort, {
    // The challenge, made to look like an older hub's
    fromHub: (index, data) => {
      if (index !== 0) return data;
      const frame = JSON.parse(String(data)) as Record<string, unknown>;
      return JSON.stringify({ t: frame.t, nonce: frame.nonce });
    },
  });
  const m = await machine(path.hubUrl, r.key, NONE);
  m.client.start();
  await sleep(400);
  // The hub never lets in a machine whose proof doesn't cover the seal
  assert.equal(r.hub.presence(MACHINE_ID), "offline");
  assert.equal(
    m.states.some((s) => s.status === "linked"),
    false
  );
  m.client.stop();
  await m.close();
  await path.close();
  await r.close();
});

test("a relay that swaps in its own one-time key and strips the proof still can't get a machine in", async () => {
  const r = await rig({ deps: { hubKey: () => generateMachineKey() } });
  await approved(r);
  const mine = newLinkKey();
  let hello: Record<string, unknown> = {};
  let seal: Seal | null = null;
  const heard: string[] = [];
  const path = await relay(r.hubPort, {
    toHub: (index, data, isBinary) => {
      if (index === 0) {
        // Its own one-time key in the machine's hello
        hello = JSON.parse(String(data)) as Record<string, unknown>;
        return JSON.stringify({ ...hello, linkKey: mine.publicKey });
      }
      // The machine's unsealed proof, sealed by the relay for the hub
      return seal ? [seal.seal(data, isBinary), true] : null;
    },
    fromHub: (index, data) => {
      if (index === 0) {
        const c = JSON.parse(String(data)) as Record<string, string>;
        seal = linkSeal(
          "machine",
          mine,
          c.linkKey,
          `${hubProofText(
            path.host,
            String(hello.hubNonce),
            c.nonce,
            String(hello.key),
            mine.publicKey,
            c.linkKey
          )}\n${c.hubKey}`
        );
        // To the machine it looks like an older hub
        return JSON.stringify({ t: "challenge", nonce: c.nonce });
      }
      const opened = seal?.open(data);
      if (opened) heard.push(String(opened.data));
      return opened ? [opened.data, opened.binary] : null;
    },
  });
  const m = await machine(path.hubUrl, r.key, NONE);
  m.client.start();
  await sleep(400);
  // The machine's proof doesn't cover the relay's key: the hub says no
  assert.deepEqual(heard.map((h) => JSON.parse(h) as unknown).slice(0, 1), [
    { t: "refused", reason: "signature check failed" },
  ]);
  assert.equal(r.hub.presence(MACHINE_ID), "offline");
  assert.equal(
    m.states.some((s) => s.status === "linked"),
    false
  );
  m.client.stop();
  await m.close();
  await path.close();
  await r.close();
});

test("a 4403 close from something that never passed the challenge doesn't stop the machine", async () => {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  let connections = 0;
  server.on("connection", (ws) => {
    connections++;
    ws.close(4403, "removed");
  });
  const port = (server.address() as AddressInfo).port;
  const m = await machine(
    `http://127.0.0.1:${port}`,
    generateMachineKey(),
    () => ({
      status: "pinned",
      publicKey: generateMachineKey().publicKey,
      enforce: true,
    })
  );
  m.client.start();
  await sleep(1600);
  assert.equal(
    m.states.some((s) => s.status === "refused" && s.reason === "removed"),
    false,
    JSON.stringify(m.states)
  );
  // It keeps trying, as it would for any dropped connection
  assert.ok(connections >= 2, `only ${connections} connection(s)`);
  m.client.stop();
  await m.close();
  for (const ws of server.clients) ws.terminate();
  await new Promise((resolve) => server.close(resolve));
});

test("on a sealed link, a forged 4403 after the challenge doesn't stop the machine", async () => {
  const hubKey = generateMachineKey();
  const r = await rig({ deps: { hubKey: () => hubKey } });
  await approved(r);
  const path = await relay(r.hubPort, {
    fromHub: (index, data, _isBinary, toMachine) => {
      if (index === 1) setTimeout(() => toMachine.close(4403, "removed"), 50);
      return data;
    },
  });
  const m = await machine(path.hubUrl, r.key, () => ({
    status: "pinned",
    publicKey: hubKey.publicKey,
    enforce: false,
  }));
  m.client.start();
  await m.until("linked");
  await sleep(1600);
  assert.equal(
    m.states.some((s) => s.status === "refused" && s.reason === "removed"),
    false,
    JSON.stringify(m.states)
  );
  assert.ok(path.connections() >= 2, "it never tried again");
  m.client.stop();
  await m.close();
  await path.close();
  await r.close();
});

test("removing a machine on the hub still stops it, sealed or not", async () => {
  for (const sealed of [true, false]) {
    const hubKey = generateMachineKey();
    const r = await rig(sealed ? { deps: { hubKey: () => hubKey } } : {});
    await approved(r);
    const c = r.client(undefined, r.key, {
      hubPin: NONE,
      onHubKey: () => {},
    });
    c.start();
    await r.until("linked");
    assert.equal(c.hubProven, sealed);
    r.hub.remove(MACHINE_ID);
    assert.deepEqual(await r.until("refused"), {
      status: "refused",
      reason: "removed",
    });
    const after = r.states.length;
    await sleep(1300);
    // Stopped for good: no new attempt
    assert.equal(r.states.length, after);
    c.stop();
    await r.close();
  }
});
