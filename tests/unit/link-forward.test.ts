/**
 * The hub's real entry points (lib/link/server.ts linkRequest and
 * linkUpgrade) in front of a real link to a machine: who gets through,
 * as the owner's browser actually sends it (a same-origin GET or a socket
 * has no Origin), and what a session on the hub may say about itself.
 */

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { listen } from "./link-rig";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-forward-"));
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
let client: import("../../lib/link/client").LinkClient;
const closers: (() => void)[] = [];

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
}

before(async () => {
  const { setFlags } = await import("../../lib/flags");
  setFlags({ machines: true });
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
  machineWss.on("connection", (socket, request) =>
    socket.send(`hello ${request.url}`)
  );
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

/** Waits until the machine has heard the switches */
async function setSwitches(agents: boolean, raw: boolean) {
  store.setMachineAgents(machineId, agents);
  if (agents) store.setMachineAgentsRaw(machineId, raw);
  server.linkHub().tellAgents(machineId);
  for (let i = 0; i < 200; i++) {
    if (client.agents === agents && client.agentsRaw === (agents && raw)) {
      return;
    }
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error("the machine never heard the switches");
}

/** The owner's page: proof cookie, same-origin, and no Origin on a GET */
const browserGet = (p: string) =>
  fetch(`${hubBase}/m/${machineId}${p}`, {
    headers: { cookie: proofCookie, "sec-fetch-site": "same-origin" },
  });

const agentGet = (p: string, headers: Record<string, string> = {}) =>
  fetch(`${hubBase}/m/${machineId}${p}`, {
    headers: { "x-agentos-origin": "agent", ...headers },
  });

const codeOf = async (res: Response) =>
  ((await res.json()) as { code?: string }).code;

function openSocket(
  p: string,
  headers: Record<string, string>
): Promise<{ ok: true; first: string } | { ok: false; status: number }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${hubBase.replace("http", "ws")}${p}`, {
      headers,
    });
    ws.on("message", (data) => {
      resolve({ ok: true, first: String(data) });
      ws.close();
    });
    ws.on("unexpected-response", (_req, res) => {
      resolve({ ok: false, status: res.statusCode ?? 0 });
      res.resume();
    });
    ws.on("close", (code) => resolve({ ok: false, status: code }));
    ws.on("error", () => {});
  });
}

test("the link here is sealed: this hub proved its identity key", () => {
  // Every check below then runs on frames that crossed a sealed link
  assert.equal(client.hubProven, true);
});

test("the owner's GET with no Origin reaches the machine, whatever the switches say", async () => {
  for (const [agents, raw] of [
    [false, false],
    [true, false],
    [true, true],
  ] as const) {
    await setSwitches(agents, raw);
    for (const p of [
      "/api/files/image?path=x.png",
      "/api/sessions",
      "/api/settings",
    ]) {
      const res = await browserGet(p);
      assert.equal(res.status, 200, `${p} with ${agents}/${raw}`);
      assert.equal(((await res.json()) as Seen).url, p);
    }
  }
});

test("the owner's terminal socket with no Origin opens on the machine", async () => {
  await setSwitches(false, false);
  const opened = await openSocket(`/m/${machineId}/ws/terminal`, {
    cookie: proofCookie,
  });
  assert.deepEqual(opened, { ok: true, first: "hello /ws/terminal" });
});

test("a session on the hub: the short list, and nothing else", async () => {
  await setSwitches(false, false);
  assert.equal(
    await codeOf(await agentGet("/api/sessions")),
    "machine_agents_off"
  );

  await setSwitches(true, false);
  const list = await agentGet("/api/sessions?settled=1&x=2");
  assert.equal(list.status, 200);
  const seen = (await list.json()) as Seen;
  assert.equal(seen.url, "/api/sessions?settled=1");
  assert.equal(seen.headers["x-agentos-origin"], "agent");
  assert.equal(seen.headers.cookie, undefined);

  const files = await agentGet("/api/files/image?path=x");
  assert.equal(files.status, 403);
  assert.equal(await codeOf(files), "machine_agent_limited");
  // A tool with no agent marker is still not the owner's browser
  const unmarked = await fetch(`${hubBase}/m/${machineId}/api/files?path=x`);
  assert.equal(await codeOf(unmarked), "machine_agent_limited");

  const socket = await openSocket(`/m/${machineId}/ws/terminal`, {});
  assert.deepEqual(socket, { ok: false, status: 403 });

  await setSwitches(true, true);
  const raw = await agentGet("/api/files/image?path=x");
  assert.equal(raw.status, 200);
  assert.equal((await openSocket(`/m/${machineId}/ws/terminal`, {})).ok, true);
});

test("a session can't pass for another machine or reset its chain", async () => {
  await setSwitches(true, false);
  const forged = await agentGet("/api/sessions", {
    "x-agentos-from-machine": "m_000000000009",
    "x-agentos-chain": "0",
    "x-agentos-link-relay": "not-the-proof",
  });
  const seen = (await forged.json()) as Seen;
  assert.equal(seen.headers["x-agentos-from-machine"], "hub");
  // Asked here: an actor this server doesn't know is at depth 0
  assert.equal(seen.headers["x-agentos-chain"], "0");
  assert.equal(seen.headers["x-agentos-link-relay"], undefined);

  // With the second switch on it goes as it came, but still not as a machine
  await setSwitches(true, true);
  const raw = (await (
    await agentGet("/api/files", {
      "x-agentos-from-machine": "m_000000000009",
      "x-agentos-chain": "7",
    })
  ).json()) as Seen;
  assert.equal(raw.headers["x-agentos-from-machine"], undefined);
  assert.equal(raw.headers["x-agentos-chain"], "0");
});

test("a relay this hub built keeps the asking machine and its chain", async () => {
  await setSwitches(true, false);
  const { linkProof } = await import("../../lib/link/up-guard");
  const relayed = (await (
    await agentGet("/api/sessions", {
      "x-agentos-from-machine": "m_000000000009",
      "x-agentos-chain": "2",
      "x-agentos-link-relay": linkProof(),
    })
  ).json()) as Seen;
  assert.equal(relayed.headers["x-agentos-from-machine"], "m_000000000009");
  assert.equal(relayed.headers["x-agentos-chain"], "2");
  assert.equal(relayed.headers["x-agentos-link-relay"], undefined);
});
