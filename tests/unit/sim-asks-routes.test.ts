/**
 * Who may call the routes of "which simulator a chat may use": the hub's
 * POST /api/sim/asks (the owner's page only; never a chat, 404 with Labs'
 * iOS Simulator off) and the Mac's POST /api/link/inbox/sim/temp/<op>
 * (the hub's own call only; delete touches only what the Mac's own record
 * says it made for a chat), against the rig's fake Mac.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-simasks-"));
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
const OWNER_UDID = "A27E077A-EB5C-4588-99A7-0567DA63FCEB";
type Post = (r: Request) => Promise<Response>;
type OpPost = (
  r: Request,
  c: { params: Promise<{ op: string }> }
) => Promise<Response>;
let asks: Post;
let temp: OpPost;
let flags: typeof import("../../lib/flags");
let grants: typeof import("../../lib/sim/chat-grants");
let chatTemp: typeof import("../../lib/sim/chat-temp");
let simctlMod: typeof import("../../lib/sim/simctl");
let platform: typeof import("../../lib/sim/platform");
let cookie = "";
let proof = "";

const link = globalThis as unknown as {
  __agentosLinkClient?: Record<string, unknown> | null;
};

before(async () => {
  const db = (await import("../../lib/db")).getDb();
  db.prepare(
    "INSERT INTO sessions (id, name, tmux_name, agent_type) VALUES (?, ?, ?, ?)"
  ).run("s1", "Toolbar fix", "claude-s1", "claude");
  platform = await import("../../lib/sim/platform");
  const still = path.join(tmp, "still.png");
  fs.writeFileSync(still, "x");
  platform.resetFakeSim({
    name: "Mac Studio",
    devices: [
      {
        udid: OWNER_UDID,
        name: "iPhone Air",
        runtime: "iOS 27.1",
        state: "Shutdown",
      },
    ],
    helper: [still],
    still,
    deviceTypes: ["iPhone Duo"],
  });
  simctlMod = await import("../../lib/sim/simctl");
  simctlMod.setSimctl(null);
  asks = (await import("../../app/api/sim/asks/route")).POST;
  temp = (await import("../../app/api/link/inbox/sim/temp/[op]/route")).POST;
  flags = await import("../../lib/flags");
  grants = await import("../../lib/sim/chat-grants");
  chatTemp = await import("../../lib/sim/chat-temp");
  const userProof = await import("../../lib/user-proof");
  cookie = `${userProof.USER_PROOF_COOKIE}=${userProof.userSecret()}`;
});

after(() => {
  link.__agentosLinkClient = null;
  platform.resetFakeSim(undefined);
  simctlMod.setSimctl(null);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const owner = () => ({
  host: HOST,
  origin: `https://${HOST}`,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
  cookie,
});
const agent = () => ({
  host: HOST,
  "content-type": "application/json",
  "x-agentos-origin": "agent",
  "x-agentos-actor": "claude-s1",
});
const req = (headers: Record<string, string>, body: unknown) =>
  new Request(`https://${HOST}/api/sim/asks`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

test("asks: 404 with the flag off, a chat is refused, the owner reads", async () => {
  flags.setFlags({ simulator: false, machines: true });
  assert.equal((await asks(req(owner(), { op: "list" }))).status, 404);
  flags.setFlags({ simulator: true, machines: true });
  const chat = await asks(req(agent(), { op: "list" }));
  assert.equal(chat.status, 403);
  // Even with the owner's cookie: a chat never answers or stops
  for (const body of [
    { op: "answer", ask: "ask_000000000000", choice: "no" },
    { op: "revoke", session: "s1", machineId: "m_0123456789ab" },
  ]) {
    const r = await asks(req({ ...agent(), cookie }, body));
    assert.equal(r.status, 403, JSON.stringify(body));
  }
  const noProof = await asks(
    req({ host: HOST, "content-type": "application/json" }, { op: "list" })
  );
  assert.equal(noProof.status, 403);
  const ok = await asks(req(owner(), { op: "list" }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { v: 1, asks: [], grants: [] });
  const gone = await asks(
    req(owner(), { op: "answer", ask: "ask_000000000000", choice: "no" })
  );
  assert.equal(gone.status, 404);
  const bad = await asks(req(owner(), { op: "answer", ask: "x" }));
  assert.equal(bad.status, 400);
  assert.ok(grants.pendingAsks(Date.now()).length === 0);
});

const inbox = (
  op: string,
  body: unknown,
  headers: Record<string, string> = {
    "x-agentos-link-proof": "",
    "x-agentos-link-machine": "hub",
  }
) => {
  const h: Record<string, string> = {
    "content-type": "application/json",
    ...headers,
  };
  if ("x-agentos-link-proof" in h && !h["x-agentos-link-proof"])
    h["x-agentos-link-proof"] = proof;
  return temp(
    new Request(`http://127.0.0.1/api/link/inbox/sim/temp/${op}`, {
      method: "POST",
      headers: h,
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ op }) }
  );
};

test("Mac inbox: only the hub; create needs the switches; delete only what it made", async () => {
  // From here on this server is a linked Mac
  const machine = await import("../../lib/link/machine");
  machine.writeLinkConfig({
    hubUrl: "https://hub.example.com",
    name: "Mac Studio",
  });
  proof = (await import("../../lib/link/up-guard")).linkProof();
  assert.equal(
    (await asks(req(owner(), { op: "list" }))).status,
    404,
    "no asks on a linked Mac"
  );
  const name = chatTemp.chatSimName();
  const make = { session: "s1", type: "iPhone Duo", name };
  assert.equal((await inbox("create", make, {})).status, 403);
  link.__agentosLinkClient = {
    agents: true,
    commands: false,
    sim: { on: true, keepMinutes: 10, most: 2 },
  };
  // This Mac's own "Let chats use the simulator" is off
  assert.equal((await inbox("create", make)).status, 403);
  const sw = await import("../../lib/sim/chat-switch");
  sw.setChatsOn(platform.simHome(), true);
  assert.equal(
    (await inbox("create", { ...make, name: "My phone" })).status,
    400
  );
  assert.equal((await inbox("nope", make)).status, 400);
  const r = await inbox("create", make);
  assert.equal(r.status, 200);
  const made = (await r.json()) as { udid: string; name: string };
  assert.equal(made.name, name);
  const list = () => simctlMod.simctl().list();
  assert.ok((await list()).some((d) => d.udid === made.udid));
  // The owner's own simulator: not in the record, so never deleted
  const own = await inbox("delete", { udid: OWNER_UDID });
  assert.equal(own.status, 200);
  assert.ok((await list()).some((d) => d.udid === OWNER_UDID));
  // Delete still works with chats turned off (cleanup)
  sw.setChatsOn(platform.simHome(), false);
  const del = await inbox("delete", { udid: made.udid, name });
  assert.equal(del.status, 200);
  assert.equal(
    (await list()).some((d) => d.udid === made.udid),
    false
  );
  assert.equal((await inbox("delete", {})).status, 400);
});
