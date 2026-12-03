/**
 * The Mac's inbox for a chat's simulator calls
 * (app/api/link/inbox/sim/[op]): only the hub's own call, then the
 * simulator, the hub's word, the hub's sessions and this Mac's own switch,
 * in that order; then the ops against the rig's fake Mac.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-siminbox-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

const BOOTED = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";
const OFF = "C27E077A-EB5C-4588-99A7-0567DA63FCEB";

type Post = (
  r: Request,
  c: { params: Promise<{ op: string }> }
) => Promise<Response>;
let inbox: Post;
let sessions: typeof import("../../lib/sim/sessions");
let platform: typeof import("../../lib/sim/platform");
let switchMod: typeof import("../../lib/sim/chat-switch");
let proof = "";

const link = globalThis as unknown as {
  __agentosLinkClient?: Record<string, unknown> | null;
};

before(async () => {
  platform = await import("../../lib/sim/platform");
  const recorded = path.join(__dirname, "fixtures", "sim-helper");
  const still = path.join(tmp, "still.png");
  fs.writeFileSync(
    still,
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  );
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
    helper: [path.join(recorded, "fake-helper.mjs"), "stream"],
    still,
  });
  const machine = await import("../../lib/link/machine");
  machine.writeLinkConfig({
    hubUrl: "https://hub.example.com",
    name: "Mac Studio",
  });
  const guard = await import("../../lib/link/up-guard");
  proof = guard.linkProof();
  link.__agentosLinkClient = {
    agents: true,
    commands: false,
    sim: { on: true, keepMinutes: 10, most: 2 },
  };
  inbox = (await import("../../app/api/link/inbox/sim/[op]/route")).POST;
  sessions = await import("../../lib/sim/sessions");
  switchMod = await import("../../lib/sim/chat-switch");
});

after(() => {
  sessions.resetSimSessions();
  link.__agentosLinkClient = null;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const call = (
  op: string,
  body: unknown,
  headers: Record<string, string> = {
    "x-agentos-link-proof": "",
    "x-agentos-link-machine": "hub",
  }
) => {
  const h = { "content-type": "application/json", ...headers };
  if ("x-agentos-link-proof" in h && !h["x-agentos-link-proof"])
    h["x-agentos-link-proof"] = proof;
  return inbox(
    new Request(`http://127.0.0.1/api/link/inbox/sim/${op}`, {
      method: "POST",
      headers: h,
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ op }) }
  );
};

const chat = { session: "s_toolbar", title: "Toolbar fix" };
const body = (extra: Record<string, unknown> = {}) => ({
  v: 1,
  chat,
  hub: "Unraid",
  ...extra,
});

test("inbox: not the hub's own call is refused before anything", async () => {
  const r = await call("list", body(), {});
  assert.equal(r.status, 403);
  const r2 = await call("list", body(), {
    "x-agentos-link-proof": "",
    "x-agentos-link-machine": "m_000000000000",
  });
  assert.equal(r2.status, 403);
});

test("inbox: the hub's word off, the hub's sessions off, the switch off", async () => {
  const simDir = platform.simHome();
  link.__agentosLinkClient = {
    agents: true,
    sim: { on: false, keepMinutes: 10, most: 2 },
  };
  let r = await call("list", body());
  assert.equal(r.status, 404);
  assert.deepEqual(await r.json(), { code: "sim_off" });
  link.__agentosLinkClient = {
    agents: false,
    sim: { on: true, keepMinutes: 10, most: 2 },
  };
  r = await call("list", body());
  assert.equal(r.status, 403);
  assert.deepEqual(await r.json(), { code: "agents_off" });
  link.__agentosLinkClient = {
    agents: true,
    sim: { on: true, keepMinutes: 10, most: 2 },
  };
  switchMod.setChatsOn(simDir, false, Date.now());
  r = await call("list", body());
  assert.equal(r.status, 403);
  assert.deepEqual(await r.json(), { code: "chats_off" });
  assert.equal(sessions.liveCount(), 0, "no session was made");
  switchMod.setChatsOn(simDir, true, Date.now());
});

test("inbox: bad bodies", async () => {
  let r = await call("nope", body());
  assert.deepEqual(await r.json(), { code: "bad_request" });
  r = await call("list", { ...body(), v: 2 });
  assert.equal(r.status, 400);
  r = await call("list", body({ chat: { session: "a b", title: "x" } }));
  assert.equal(r.status, 400);
  r = await call("list", body({ chat: { ...chat, extra: 1 } }));
  assert.equal(r.status, 400);
  r = await call(
    "tap",
    body({ device: BOOTED, x: 1, y: 2, run: "cmd_1a2b3c4d5e6f" })
  );
  assert.equal(r.status, 400, "run is the hub's field only");
  r = await call("type", body({ device: BOOTED, text: "x".repeat(201) }));
  assert.deepEqual(await r.json(), { code: "too_long" });
});

test("inbox: list, then a tap and a screenshot on the running one", async () => {
  let r = await call("list", body());
  assert.equal(r.status, 200);
  const list = await r.json();
  assert.equal(list.most, 2);
  assert.equal(list.running, 1);
  assert.deepEqual(
    list.simulators.map((s: { name: string; running: boolean }) => [
      s.name,
      s.running,
    ]),
    [
      ["iPhone 17 Pro", true],
      ["iPhone Air", false],
    ]
  );
  r = await call("tap", body({ device: "iPhone Air", x: 10, y: 10 }));
  assert.deepEqual(await r.json(), {
    code: "not_running",
    params: { device: "iPhone Air" },
  });
  r = await call("tap", body({ device: "nothing", x: 10, y: 10 }));
  assert.equal(r.status, 404);
  r = await call("tap", body({ device: "iphone 17 pro", x: 10, y: 10 }));
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  assert.deepEqual(await r.json(), {
    ok: true,
    device: { udid: BOOTED, name: "iPhone 17 Pro" },
  });
  r = await call("tap", body({ device: BOOTED, x: 5000, y: 10 }));
  const off = await r.json();
  assert.equal(off.code, "off_screen");
  assert.deepEqual(off.params.points, { w: 420, h: 912 });
  r = await call("screenshot", body({ device: BOOTED }));
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /^image\/(png|jpeg)$/);
  assert.equal(r.headers.get("x-agentos-sim-udid"), BOOTED);
  assert.equal(
    decodeURIComponent(r.headers.get("x-agentos-sim-name")!),
    "iPhone 17 Pro"
  );
  assert.ok(Number(r.headers.get("x-agentos-sim-w")) > 0);
  // the chat holds the device; the switch off ends it
  assert.equal(sessions.chatUsing(BOOTED)?.session, "s_toolbar");
  r = await call("tap", body({ device: OFF, x: 1, y: 1 }));
  assert.equal(r.status, 409, "one device per chat (the other is not running)");
  sessions.endAllChats();
  assert.equal(sessions.chatUsing(BOOTED), null);
});

test("inbox: stop only what AgentOS started; open an app that isn't there", async () => {
  let r = await call("stop", body({ device: BOOTED }));
  assert.deepEqual(await r.json(), {
    code: "not_ours",
    params: { device: "iPhone 17 Pro" },
  });
  r = await call(
    "open",
    body({ device: BOOTED, bundleId: "com.example.Nope" })
  );
  assert.deepEqual(await r.json(), {
    code: "not_installed",
    params: { device: "iPhone 17 Pro" },
  });
  r = await call(
    "install",
    body({
      device: BOOTED,
      install: {
        run: "cmd_1a2b3c4d5e6f",
        n: 0,
        sha256: "0".repeat(64),
        path: "build/A.app",
      },
    })
  );
  assert.deepEqual(await r.json(), { code: "commands_off" });
});
