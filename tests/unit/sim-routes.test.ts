/**
 * The simulator's HTTP routes (app/api/sim/*) for every kind of caller:
 * the owner's page, a chat, a session on another machine, no proof, and
 * everyone with Labs' iOS Simulator off. Against the rig's fake Mac.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-simroute-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
])
  delete process.env[key];

const HOST = "agent.example.com";
const BOOTED = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";
const OFF = "C27E077A-EB5C-4588-99A7-0567DA63FCEB";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type Post = (r: Request) => Promise<Response>;
let sim: Post;
let shot: Post;
let targets: Post;
let settings: Post;
let flags: typeof import("../../lib/flags");
let sessions: typeof import("../../lib/sim/sessions");
let cookie = "";

before(async () => {
  const still = path.join(tmp, "still.png");
  fs.writeFileSync(still, PNG);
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
    ],
    helper: [
      path.join(__dirname, "fixtures", "sim-helper", "fake-helper.mjs"),
      "stream",
    ],
    still,
  });
  sim = (await import("../../app/api/sim/route")).POST;
  shot = (await import("../../app/api/sim/screenshot/route")).POST;
  targets = (await import("../../app/api/sim/targets/route")).POST;
  settings = (await import("../../app/api/sim/settings/route")).POST;
  flags = await import("../../lib/flags");
  sessions = await import("../../lib/sim/sessions");
  const proof = await import("../../lib/user-proof");
  cookie = `${proof.USER_PROOF_COOKIE}=${proof.userSecret()}`;
});

after(() => {
  sessions.resetSimSessions();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const owner = () => ({
  host: HOST,
  origin: `https://${HOST}`,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
  cookie,
});

const req = (
  url: string,
  body: unknown,
  headers: Record<string, string> = owner()
) =>
  new Request(`https://${HOST}${url}`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("flag off: every route answers 404", async () => {
  flags.setFlags({ simulator: false, machines: true });
  assert.equal((await sim(req("/api/sim", { op: "devices" }))).status, 404);
  assert.equal(
    (await shot(req("/api/sim/screenshot", { udid: BOOTED }))).status,
    404
  );
  assert.equal((await targets(req("/api/sim/targets", {}))).status, 404);
  assert.equal(
    (
      await settings(
        req("/api/sim/settings", {
          machineId: "m_000000000001",
          keepMinutes: 10,
          most: 2,
        })
      )
    ).status,
    404
  );
});

test("never a session's: a chat, another machine's session or no proof is 403", async () => {
  flags.setFlags({ simulator: true, machines: true });
  for (const headers of [
    { ...owner(), "x-agentos-origin": "agent", "x-agentos-actor": "claude-s1" },
    { ...owner(), "x-agentos-from-machine": "m_00000000000a" },
    { host: HOST, "content-type": "application/json" },
  ]) {
    for (const [fn, url, body] of [
      [sim, "/api/sim", { op: "devices" }],
      [shot, "/api/sim/screenshot", { udid: BOOTED }],
      [targets, "/api/sim/targets", {}],
    ] as const) {
      const r = await fn(req(url, body, headers));
      assert.equal(r.status, 403, `${url} ${JSON.stringify(headers)}`);
      assert.equal((await r.json()).error, "user_only");
    }
  }
});

test("devices, here and usage for the owner", async () => {
  flags.setFlags({ simulator: true, machines: true });
  const d = await (await sim(req("/api/sim", { op: "devices" }))).json();
  assert.equal(d.devices.length, 2);
  assert.equal(d.devices[0].udid, BOOTED, "booted first");
  assert.equal(d.devices[0].startedByAgentOS, false);
  const h = await (await sim(req("/api/sim", { op: "here" }))).json();
  assert.equal(h.state, "ready");
  assert.equal(h.deviceCount, 2);
  assert.equal((await sim(req("/api/sim", { op: "nope" }))).status, 400);
  assert.equal((await sim(req("/api/sim", "{bad"))).status, 400);
  assert.equal(
    (await sim(req("/api/sim", { op: "x", pad: "y".repeat(3000) }))).status,
    413
  );
});

test("start, then stop only what AgentOS started", async () => {
  flags.setFlags({ simulator: true, machines: true });
  // a device AgentOS didn't start can't be stopped from here
  const r0 = await sim(req("/api/sim", { op: "stop", udid: BOOTED }));
  assert.equal(r0.status, 409);
  assert.equal((await r0.json()).error, "not_ours");
  // an unknown or malformed device
  for (const udid of ["E27E077A-EB5C-4588-99A7-0567DA63FCEB", "nope", 3])
    assert.equal(
      (await sim(req("/api/sim", { op: "start", udid }))).status,
      404
    );
  // most at once is 2: one is running, a second may start
  const r1 = await sim(req("/api/sim", { op: "start", udid: OFF }));
  assert.equal(r1.status, 202);
  const end = Date.now() + 3000;
  let state = "";
  while (state !== "booted" && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 100));
    const d = await (await sim(req("/api/sim", { op: "devices" }))).json();
    state = d.devices.find((x: { udid: string }) => x.udid === OFF).state;
  }
  assert.equal(state, "booted");
  const d = await (await sim(req("/api/sim", { op: "devices" }))).json();
  assert.equal(
    d.devices.find((x: { udid: string }) => x.udid === OFF).startedByAgentOS,
    true
  );
  const r2 = await sim(
    req("/api/sim", { op: "stop", udid: OFF, client: "phone" })
  );
  assert.equal(r2.status, 200);
  const u = await (await sim(req("/api/sim", { op: "usage" }))).json();
  assert.deepEqual(
    u.recent.slice(0, 2).map((x: { text: string }) => typeof x.text),
    ["string", "string"]
  );
});

test("a simulator someone else boots later is never stopped as one AgentOS started", async () => {
  flags.setFlags({ simulator: true, machines: true });
  const { simctl, forgetDeviceList } = await import("../../lib/sim/simctl");
  const { markStarted } = await import("../../lib/sim/started");
  const { simHome } = await import("../../lib/sim/platform");
  const devices = async () =>
    (await (await sim(req("/api/sim", { op: "devices" }))).json()).devices.find(
      (x: { udid: string }) => x.udid === OFF
    ) as { state: string; startedByAgentOS: boolean };
  const booted = async () => {
    const end = Date.now() + 3000;
    while ((await devices()).state !== "booted" && Date.now() < end)
      await new Promise((r) => setTimeout(r, 100));
  };
  // 1) AgentOS starts it a while ago, then Xcode shuts it down, the page
  //    lists it, then the owner boots it themselves
  assert.equal(
    (await sim(req("/api/sim", { op: "start", udid: OFF }))).status,
    202
  );
  await booted();
  assert.equal((await devices()).startedByAgentOS, true);
  // (its mark moved back, as if that was a while ago)
  markStarted(simHome(), OFF, Date.now() - 20_000);
  await simctl().shutdown(OFF);
  forgetDeviceList();
  assert.equal((await devices()).startedByAgentOS, false);
  await simctl().boot(OFF);
  forgetDeviceList();
  await booted();
  assert.equal((await devices()).startedByAgentOS, false);
  const r1 = await sim(req("/api/sim", { op: "stop", udid: OFF }));
  assert.equal(r1.status, 409);
  assert.equal((await r1.json()).error, "not_ours");
  assert.equal(
    (await devices()).state,
    "booted",
    "the owner's simulator runs on"
  );
  // 2) nobody saw it shut down, but simctl says it was booted long after
  //    AgentOS's boot (a Mac restart, then the owner's own boot)
  markStarted(simHome(), OFF, Date.now() - 10 * 60_000);
  assert.equal((await devices()).startedByAgentOS, false);
  assert.equal(
    (await sim(req("/api/sim", { op: "stop", udid: OFF }))).status,
    409
  );
  await simctl().shutdown(OFF);
  forgetDeviceList();
});

test("screenshot: a PNG to download, of a booted device only", async () => {
  flags.setFlags({ simulator: true, machines: true });
  const r = await shot(req("/api/sim/screenshot", { udid: BOOTED }));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "image/png");
  assert.match(
    r.headers.get("content-disposition") ?? "",
    /^attachment; filename="iPhone 17 Pro \d{4}-\d\d-\d\d at \d\d\.\d\d\.\d\d\.png"$/
  );
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG);
  assert.equal(
    (await shot(req("/api/sim/screenshot", { udid: OFF }))).status,
    503
  );
  assert.equal(
    (await shot(req("/api/sim/screenshot", { udid: BOOTED, format: "gif" })))
      .status,
    400
  );
});

test("targets on a hub; settings refuse a machine that isn't approved", async () => {
  flags.setFlags({ simulator: true, machines: true });
  const t = await (await targets(req("/api/sim/targets", {}))).json();
  // the rig's fake Mac is the hub here
  assert.equal(t.targets[0].kind, "here");
  assert.equal(t.targets[0].name, "Mac Studio");
  const s = await settings(
    req("/api/sim/settings", {
      machineId: "m_000000000001",
      keepMinutes: 10,
      most: 2,
    })
  );
  assert.equal(s.status, 404);
  const bad = await settings(
    req("/api/sim/settings", {
      machineId: "m_000000000001",
      keepMinutes: 7,
      most: 2,
    })
  );
  assert.equal(bad.status, 400);
});

test("Let chats use the simulator: only the owner's page turns it on, here says so, off ends chats", async () => {
  flags.setFlags({ simulator: true, machines: true });
  const h0 = await (await sim(req("/api/sim", { op: "here" }))).json();
  assert.deepEqual(h0.chats, { on: false, installs: false });
  // never a chat's, never another machine's, never without the proof
  for (const headers of [
    { ...owner(), "x-agentos-origin": "agent", "x-agentos-actor": "claude-s1" },
    { ...owner(), "x-agentos-from-machine": "m_00000000000a" },
    { host: HOST, "content-type": "application/json" },
    { ...owner(), cookie: "" },
  ]) {
    const r = await sim(req("/api/sim", { op: "chats", on: true }, headers));
    assert.equal(r.status, 403, JSON.stringify(headers));
  }
  assert.equal(
    (await sim(req("/api/sim", { op: "chats", on: "yes" }))).status,
    400
  );
  assert.equal(
    (await sim(req("/api/sim", { op: "chats", on: true, x: 1 }))).status,
    400
  );
  const { chatsOn } = await import("../../lib/sim/chat-switch");
  const { simHome } = await import("../../lib/sim/platform");
  assert.equal(chatsOn(simHome()), false);
  const on = await sim(req("/api/sim", { op: "chats", on: true }));
  assert.equal(on.status, 200);
  assert.deepEqual(await on.json(), { chats: { on: true, installs: false } });
  assert.equal(chatsOn(simHome()), true);
  const h1 = await (await sim(req("/api/sim", { op: "here" }))).json();
  assert.deepEqual(h1.chats, { on: true, installs: false });
  const off = await sim(req("/api/sim", { op: "chats", on: false }));
  assert.deepEqual(await off.json(), { chats: { on: false, installs: false } });
  assert.equal(chatsOn(simHome()), false);
});

test("the owner's start answers are as before: already running, most at once", async () => {
  flags.setFlags({ simulator: true, machines: true });
  const r = await sim(req("/api/sim", { op: "start", udid: BOOTED }));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { state: "booted" });
  const { setSimctl, fakeSimctl } = await import("../../lib/sim/simctl");
  const platform = await import("../../lib/sim/platform");
  const fake = platform.fakeSim()!;
  // both running: most (2) is reached
  const both = fakeSimctl({
    ...fake,
    devices: fake.devices.map((d) => ({ ...d, state: "Booted" })),
  });
  const extra = {
    ...both,
    list: async () => [
      ...(await both.list()).map((d) =>
        d.udid === OFF ? { ...d, state: "shutdown" as const } : d
      ),
      {
        udid: "D27E077A-EB5C-4588-99A7-0567DA63FCEB",
        name: "iPad",
        runtime: "iOS 27.1",
        state: "booted" as const,
        used: true,
      },
    ],
  };
  setSimctl(extra);
  const m = await sim(req("/api/sim", { op: "start", udid: OFF }));
  assert.equal(m.status, 409);
  assert.deepEqual(await m.json(), {
    error: "most",
    text: "Mac Studio is already running 2 simulators. Stop one first, or allow more in Settings, Machines, Mac Studio.",
  });
  setSimctl(null);
});

test("the hub's half of Let chats use the simulator: the owner's page only, through settings; never through preferences", async () => {
  flags.setFlags({ simulator: true, machines: true });
  const store = await import("../../lib/link/store");
  const hubWord = await import("../../lib/sim/hub-word");
  const m = store.createPendingMachine({
    name: "Mac Studio",
    publicKey: "k".repeat(44),
    platform: "darwin",
    sha: null,
    signedInAs: null,
  });
  // not approved yet: not there
  assert.equal(
    (await settings(req("/api/sim/settings", { machineId: m.id, chats: true })))
      .status,
    404
  );
  store.approveMachine(m.id);
  // never a chat's, never another machine's, never without the proof
  for (const headers of [
    { ...owner(), "x-agentos-origin": "agent", "x-agentos-actor": "claude-s1" },
    { ...owner(), "x-agentos-from-machine": "m_00000000000a" },
    { host: HOST, "content-type": "application/json" },
  ]) {
    const r = await settings(
      req("/api/sim/settings", { machineId: m.id, chats: true }, headers)
    );
    assert.equal(r.status, 403, JSON.stringify(headers));
  }
  assert.equal(hubWord.hubChatsOn(m.id), false);
  assert.equal(
    (
      await settings(
        req("/api/sim/settings", { machineId: m.id, chats: "yes" })
      )
    ).status,
    400
  );
  const on = await settings(
    req("/api/sim/settings", { machineId: m.id, chats: true })
  );
  assert.deepEqual(await on.json(), { chats: true });
  assert.equal(hubWord.hubChatsOn(m.id), true);
  // the keep and most settings are untouched by it
  assert.deepEqual(hubWord.simSettingsFor(m.id), { keepMinutes: 10, most: 2 });
  // a session can't write it (or the keep and most settings) as a preference
  const prefs = (await import("../../app/api/preferences/route")).PUT;
  for (const key of ["simulatorChats", "simulator"]) {
    const r = await prefs(
      new Request(`https://${HOST}/api/preferences`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          key,
          value: { [m.id]: { on: false, most: 3 } },
        }),
      })
    );
    assert.equal(r.status, 400, key);
  }
  assert.equal(hubWord.hubChatsOn(m.id), true);
  const off = await settings(
    req("/api/sim/settings", { machineId: m.id, chats: false })
  );
  assert.deepEqual(await off.json(), { chats: false });
  assert.equal(hubWord.hubChatsOn(m.id), false);
  store.removeMachine(m.id);
});

test("any shuts down a simulator AgentOS didn't start, and only the exact word true", async () => {
  flags.setFlags({ simulator: true, machines: true });
  for (const any of [undefined, false, "true", 1]) {
    const r = await sim(req("/api/sim", { op: "stop", udid: BOOTED, any }));
    assert.equal(r.status, 409);
    assert.equal((await r.json()).error, "not_ours");
  }
  const r = await sim(req("/api/sim", { op: "stop", udid: BOOTED, any: true }));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).state, "shutdown");
  assert.equal(
    (await sim(req("/api/sim", { op: "rotate", udid: BOOTED }))).status,
    400
  );
});
