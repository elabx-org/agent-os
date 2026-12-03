/**
 * A viewer that floods the simulator's socket through the hub
 * (lib/link/hub.ts forwardUpgrade with lib/sim/rate.ts): the hub drops what
 * is over the rate and closes it with 4429, so the flood never fills the
 * link that terminals and everything else share.
 */

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { listen } from "./link-rig";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-simflood-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home");
process.env.AGENTOS_SHA = "testsha";

type Server = typeof import("../../lib/link/server");
type Store = typeof import("../../lib/link/store");
let server: Server;
let store: Store;
let proofCookie = "";
let hubBase = "";
let machineId = "";
let received = 0;
let client: import("../../lib/link/client").LinkClient;
const closers: (() => void)[] = [];

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
}

before(async () => {
  const { setFlags } = await import("../../lib/flags");
  setFlags({ machines: true, simulator: true });
  server = await import("../../lib/link/server");
  store = await import("../../lib/link/store");
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  proofCookie = `${USER_PROOF_COOKIE}=${userSecret()}`;

  // The machine's AgentOS: echoes what it was asked
  const machine = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          method: req.method,
          url: req.url,
          headers: req.headers,
        })
      );
    });
  });
  const machineWss = new WebSocketServer({ server: machine });
  machineWss.on("connection", (socket, request) => {
    socket.on("message", () => received++);
    socket.send(`hello ${request.url}`);
  });
  const machinePort = await listen(machine);

  // The hub: only the link's entry points
  const hub = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://hub");
    if (!server.linkRequest(req, res, url)) {
      res.writeHead(418);
      res.end();
    }
  });
  hub.on("upgrade", (request, socket, head) => {
    const pathname = new URL(request.url ?? "/", "http://hub").pathname;
    if (server.linkDialIn(request, socket, head, pathname)) return;
    if (!server.linkUpgrade(request, socket, head)) socket.destroy();
  });
  const hubPort = await listen(hub);
  hubBase = `http://127.0.0.1:${hubPort}`;

  const { LinkClient } = await import("../../lib/link/client");
  const { generateMachineKey } = await import("../../lib/link/keys");
  const linked = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("never linked")), 5000);
    client = new LinkClient({
      hubUrl: hubBase,
      key: generateMachineKey(),
      name: "Test Mac",
      localPort: machinePort,
      sha: "testsha",
      code: server.linkHub().createPairingCode().code,
      userCookie: () => "agentos_u=machine",
      onState: (state) => {
        if (state.status === "pending") {
          machineId = store.listMachines()[0].id;
          server.linkHub().approve(machineId);
        }
        if (state.status === "linked") {
          clearTimeout(timer);
          resolve();
        }
      },
    });
  });
  client.start();
  await linked;

  closers.push(
    () => client.stop(),
    () => machineWss.close(),
    () => {
      hub.closeAllConnections();
      hub.close();
    },
    () => {
      machine.closeAllConnections();
      machine.close();
    }
  );
});

after(() => {
  for (const close of closers) close();
});

test("100,000 acks in a burst: the hub closes it with 4429 and relays only a few thousand", async () => {
  const ws = new WebSocket(
    `${hubBase.replace("http", "ws")}/m/${machineId}/ws/sim?device=A27E077A-EB5C-4588-99A7-0567DA63FCEB`,
    {
      headers: { cookie: proofCookie, origin: hubBase },
      perMessageDeflate: false,
    }
  );
  const closed = new Promise<number>((r) => ws.on("close", (c) => r(c)));
  await new Promise<void>((r) => ws.once("message", () => r()));
  const ack = JSON.stringify({
    t: "ack",
    s: "v",
    seq: 4294967295,
    decodeMs: 0,
  });
  let sent = 0;
  while (sent < 100_000 && ws.readyState === WebSocket.OPEN) {
    ws.send(ack);
    sent++;
    if (sent % 5000 === 0) await new Promise((r) => setImmediate(r));
  }
  assert.equal(await closed, 4429);
  // The link stays quick for everything else
  const t0 = Date.now();
  const res = await fetch(`${hubBase}/m/${machineId}/api/sessions`, {
    headers: { cookie: proofCookie, "sec-fetch-site": "same-origin" },
  });
  await res.text();
  assert.ok(Date.now() - t0 < 1000, `round trip ${Date.now() - t0} ms`);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(received <= 2100, `the machine got ${received} of ${sent}`);
});

test("an honest page's pace goes through untouched", async () => {
  received = 0;
  const ws = new WebSocket(
    `${hubBase.replace("http", "ws")}/m/${machineId}/ws/sim?device=A27E077A-EB5C-4588-99A7-0567DA63FCEB`,
    {
      headers: { cookie: proofCookie, origin: hubBase },
      perMessageDeflate: false,
    }
  );
  await new Promise<void>((r) => ws.once("message", () => r()));
  for (let i = 0; i < 200; i++) {
    ws.send(JSON.stringify({ t: "ack", s: "v", seq: i + 1, decodeMs: 1 }));
    await new Promise((r) => setTimeout(r, 4));
  }
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(received, 200);
  assert.equal(ws.readyState, WebSocket.OPEN);
  ws.close();
});
