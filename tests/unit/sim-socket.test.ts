/**
 * /ws/sim (lib/sim/socket.ts): the guards in their order, then the checks
 * after the socket opens, against a loopback server running the rig's fake
 * Mac (the same seam as AGENTOS_FAKE_SIM) and the fake helper.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-simsock-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
])
  delete process.env[key];

const FIX = path.join(__dirname, "fixtures", "sim-helper");
const BOOTED = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";
const OFF = "C27E077A-EB5C-4588-99A7-0567DA63FCEB";
const OTHER = "D27E077A-EB5C-4588-99A7-0567DA63FCEB";

let port = 0;
let server: http.Server;
let cookie = "";
let mod: typeof import("../../lib/sim/socket");
let flags: typeof import("../../lib/flags");
let sessions: typeof import("../../lib/sim/sessions");
let edge: typeof import("../../lib/edge-trust");

before(async () => {
  const still = path.join(tmp, "still.jpg");
  fs.writeFileSync(still, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const platform = await import("../../lib/sim/platform");
  platform.resetFakeSim({
    name: "Mac Studio",
    devices: [
      {
        udid: BOOTED,
        name: "iPhone 17 Pro",
        runtime: "iOS 27.1",
        state: "Booted",
      },
      { udid: OFF, name: "iPhone Air", runtime: "iOS 27.1", state: "Shutdown" },
      { udid: OTHER, name: "iPhone 16", runtime: "iOS 27.1", state: "Booted" },
    ],
    helper: [path.join(FIX, "fake-helper.mjs"), "stream", "still"],
    still,
  });
  mod = await import("../../lib/sim/socket");
  flags = await import("../../lib/flags");
  sessions = await import("../../lib/sim/sessions");
  edge = await import("../../lib/edge-trust");
  const proof = await import("../../lib/user-proof");
  cookie = `${proof.USER_PROOF_COOKIE}=${proof.userSecret()}`;
  server = http.createServer((_q, r) => r.end());
  server.on("upgrade", (req, socket, head) =>
    mod.simUpgrade(req, socket, head)
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as AddressInfo).port;
});

after(async () => {
  sessions.resetSimSessions();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

function open(
  url: string,
  headers: Record<string, string> = { cookie }
): Promise<{ ws: WebSocket | null; status: number; body: string }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${url}`, { headers });
    collected.set(ws, collectNow(ws));
    ws.on("unexpected-response", (_req, res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () =>
        resolve({ ws: null, status: res.statusCode ?? 0, body })
      );
    });
    ws.on("open", () => resolve({ ws, status: 101, body: "" }));
    ws.on("error", () => {});
  });
}

const collected = new Map<WebSocket, ReturnType<typeof collectNow>>();
const collect = (ws: WebSocket) => collected.get(ws)!;

function collectNow(ws: WebSocket) {
  const texts: Record<string, unknown>[] = [];
  const binary: Buffer[] = [];
  let code: number | null = null;
  ws.on("message", (d, isBinary) => {
    if (isBinary) binary.push(d as Buffer);
    else texts.push(JSON.parse(String(d)));
  });
  const closed = new Promise<number>((r) =>
    ws.on("close", (c) => {
      code = c;
      r(c);
    })
  );
  return { texts, binary, closed, code: () => code };
}

const hello = (viewer: string) =>
  JSON.stringify({
    t: "hello",
    v: 1,
    viewer: viewer.padEnd(16, "x"),
    codecs: ["h264", "jpeg"],
    h264Max: 0,
    screen: { w: 1400, h: 900, dpr: 1 },
    client: "desktop",
    pref: "auto",
    net: "wifi",
    visible: true,
  });

const url = (udid = BOOTED) => `/ws/sim?device=${udid}`;

test("flag off: refused 404 before any socket server exists", async () => {
  flags.setFlags({ simulator: false });
  const r = await open(url());
  assert.equal(r.status, 404);
  assert.deepEqual(JSON.parse(r.body), { error: "sim_off" });
  assert.equal(mod.simWssExists(), false);
});

test("the guards in order: path and query, then the owner, then the flag", async () => {
  flags.setFlags({ simulator: false });
  for (const bad of [
    "/ws/sim",
    `/ws/sim?device=${BOOTED.toLowerCase()}`,
    `/ws/sim?device=${BOOTED}&x=1`,
    `/ws/sim?device=${BOOTED}&device=${BOOTED}`,
    `/ws/sim?device=${BOOTED}&machine=m_000000000001`,
    `/ws/sim/extra?device=${BOOTED}`,
  ]) {
    assert.equal((await open(bad)).status, 400, bad);
  }
  // the owner check comes before the flag: 403 even with it off
  assert.equal((await open(url(), {})).status, 403);
  assert.equal(
    (await open(url(), { cookie, "x-agentos-origin": "agent" })).status,
    403
  );
  assert.equal((await open(url(), { cookie: "agentos_u=forged" })).status, 403);
  assert.equal(mod.simWssExists(), false);
});

test("down the link: only the proven hub's word counts, not the Mac's own flag", async () => {
  flags.setFlags({ simulator: true });
  const mark = { [edge.LINK_LOCAL_HEADER]: edge.linkLocalMark() };
  const g = globalThis as { __agentosLinkClient?: unknown };
  g.__agentosLinkClient = null;
  assert.equal((await open(url(), { cookie, ...mark })).status, 404, "no word");
  g.__agentosLinkClient = { sim: { on: false, keepMinutes: 10, most: 2 } };
  assert.equal(
    (await open(url(), { cookie, ...mark })).status,
    404,
    "said off"
  );
  g.__agentosLinkClient = { sim: { on: true, keepMinutes: 10, most: 2 } };
  const r = await open(url(), { cookie, ...mark });
  assert.equal(r.status, 101);
  r.ws!.close();
  // A forged mark is a local page: the Mac's own flag
  g.__agentosLinkClient = { sim: { on: false, keepMinutes: 10, most: 2 } };
  const forged = await open(url(), {
    cookie,
    [edge.LINK_LOCAL_HEADER]: "0".repeat(64),
  });
  assert.equal(forged.status, 101);
  forged.ws!.close();
  g.__agentosLinkClient = undefined;
});

test("a device that isn't booted: words first, then 4404", async () => {
  flags.setFlags({ simulator: true });
  const r = await open(url(OFF));
  const c = collect(r.ws!);
  assert.equal(await c.closed, 4404);
  assert.deepEqual(c.texts[0], {
    t: "error",
    code: "not_booted",
    text: "iPhone Air isn't running on Mac Studio. Start it first.",
  });
});

test("bad JSON, a message before hello, or a binary that isn't a touch: 4400", async () => {
  flags.setFlags({ simulator: true });
  for (const send of [
    (ws: WebSocket) => ws.send("{nope"),
    (ws: WebSocket) => ws.send(JSON.stringify({ t: "ping", at: 1 })),
    (ws: WebSocket) => {
      ws.send(hello("bin"));
      ws.send(Buffer.alloc(16, 1));
    },
    (ws: WebSocket) => {
      ws.send(hello("two"));
      ws.send(hello("two"));
    },
  ]) {
    const r = await open(url());
    const c = collect(r.ws!);
    send(r.ws!);
    assert.equal(await c.closed, 4400);
  }
});

test("hello: the state, then the picture; four viewers at most; most at once", async () => {
  flags.setFlags({ simulator: true });
  const opened: { ws: WebSocket; c: ReturnType<typeof collect> }[] = [];
  for (let i = 0; i < 4; i++) {
    const r = await open(url());
    const c = collect(r.ws!);
    r.ws!.send(hello(`v${i}`));
    opened.push({ ws: r.ws!, c });
  }
  const first = opened[0].c;
  const end = Date.now() + 4000;
  while (first.binary.length < 2 && Date.now() < end)
    await new Promise((r) => setTimeout(r, 20));
  assert.equal(first.texts[0].t, "state");
  assert.equal((first.texts[0] as { machine: string }).machine, "Mac Studio");
  assert.ok(first.binary.length >= 2, "a config and a picture");
  // The fifth is turned away
  const fifth = await open(url());
  const c5 = collect(fifth.ws!);
  fifth.ws!.send(hello("v4"));
  assert.equal(await c5.closed, 4409);
  assert.equal(
    c5.texts[0].text,
    "Close the simulator on another device first."
  );
  // The same page reconnecting is not a fifth
  const again = await open(url());
  const ca = collect(again.ws!);
  again.ws!.send(hello("v0"));
  const end2 = Date.now() + 3000;
  while (!ca.texts.length && Date.now() < end2)
    await new Promise((r) => setTimeout(r, 20));
  assert.equal(ca.texts[0].t, "state");
  assert.equal(await first.closed, 1000, "its old socket goes quietly");
  // A third device while two have viewers: most at once is 2
  const other = await open(url(OTHER));
  const co = collect(other.ws!);
  other.ws!.send(hello("o1"));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(co.code(), null, "a second device is fine");
  for (const o of [
    ...opened.slice(1),
    { ws: again.ws!, c: ca },
    { ws: other.ws!, c: co },
  ])
    o.ws.close();
  await new Promise((r) => setTimeout(r, 200));
});

test("no hello within 5 s: 4400", async () => {
  flags.setFlags({ simulator: true });
  const r = await open(url());
  const c = collect(r.ws!);
  assert.equal(await c.closed, 4400);
});

test("the rate: a flood closes with 4429", async () => {
  const { Rate } = mod;
  const r = new Rate(0);
  const seen = new Set<string>();
  for (let t = 0; t < 3000; t += 0.5) seen.add(r.take(t));
  assert.ok(seen.has("flood"));
  const calm = new Rate(0);
  const kinds = new Set<string>();
  for (let t = 0; t < 5000; t += 5) kinds.add(calm.take(t));
  assert.deepEqual([...kinds], ["ok"], "200 a second is fine");
});
