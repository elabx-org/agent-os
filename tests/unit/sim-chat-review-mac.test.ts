/**
 * A chat's calls on the Mac (app/api/link/inbox/sim/[op], lib/sim/chat-mac.ts)
 * against the rig's fake Mac: chats turned off while a call waits, a chat
 * stops only a simulator it started itself, and a stop that fails says so.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-simreview-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

const BOOTED = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";
const OFF = "C27E077A-EB5C-4588-99A7-0567DA63FCEB";
const OFF2 = "D27E077A-EB5C-4588-99A7-0567DA63FCEB";

type Post = (
  r: Request,
  c: { params: Promise<{ op: string }> }
) => Promise<Response>;
let inbox: Post;
let sessions: typeof import("../../lib/sim/sessions");
let simctlMod: typeof import("../../lib/sim/simctl");
let chatMac: typeof import("../../lib/sim/chat-mac");
let started: typeof import("../../lib/sim/started");
let sw: typeof import("../../lib/sim/chat-switch");
let simDir = "";
let proof = "";

const link = globalThis as unknown as {
  __agentosLinkClient?: Record<string, unknown> | null;
};

before(async () => {
  const platform = await import("../../lib/sim/platform");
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
      { udid: OFF2, name: "iPad Air", runtime: "iOS 27.1", state: "Shutdown" },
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
    sim: { on: true, keepMinutes: 10, most: 3 },
  };
  inbox = (await import("../../app/api/link/inbox/sim/[op]/route")).POST;
  sessions = await import("../../lib/sim/sessions");
  simctlMod = await import("../../lib/sim/simctl");
  chatMac = await import("../../lib/sim/chat-mac");
  started = await import("../../lib/sim/started");
  sw = await import("../../lib/sim/chat-switch");
  simDir = platform.simHome();
  sw.setChatsOn(simDir, true, Date.now());
  const app = path.join(tmp, "Feather.app");
  fs.mkdirSync(app);
  fs.writeFileSync(
    path.join(app, "Info.plist"),
    JSON.stringify({ CFBundleIdentifier: "com.example.Feather" })
  );
  await simctlMod.simctl().install(BOOTED, app);
});

after(() => {
  sessions.resetSimSessions();
  link.__agentosLinkClient = null;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const call = async (op: string, session: string, extra: object = {}) => {
  const r = await inbox(
    new Request(`http://127.0.0.1/api/link/inbox/sim/${op}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-agentos-link-proof": proof,
        "x-agentos-link-machine": "hub",
      },
      body: JSON.stringify({
        v: 1,
        chat: { session, title: session },
        hub: "Unraid",
        ...extra,
      }),
    }),
    { params: Promise.resolve({ op }) }
  );
  const type = r.headers.get("content-type") ?? "";
  return {
    status: r.status,
    body: type.startsWith("application/json") ? await r.json() : null,
  };
};

/** simctl with some calls changed for one test */
async function withSimctl<T>(
  change: (
    base: ReturnType<typeof simctlMod.simctl>
  ) => Partial<ReturnType<typeof simctlMod.simctl>>,
  f: () => Promise<T>
): Promise<T> {
  const base = simctlMod.simctl();
  simctlMod.setSimctl({ ...base, ...change(base) });
  try {
    return await f();
  } finally {
    simctlMod.setSimctl(base);
  }
}

test("chats turned off while the Mac lists its simulators: the tap is refused", async () => {
  chatMac.resetChatMac();
  const r = await withSimctl(
    (base) => ({
      list: async () => {
        sw.setChatsOn(simDir, false, Date.now());
        sessions.endAllChats();
        return base.list();
      },
    }),
    () => call("tap", "s_a", { device: BOOTED, x: 10, y: 10 })
  );
  sw.setChatsOn(simDir, true, Date.now());
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.code, "chats_off");
  assert.equal(sessions.chatUsing(BOOTED), null, "no hold was taken");
});

test("chats turned off while an app is looked for: it isn't opened", async () => {
  chatMac.resetChatMac();
  sessions.endAllChats();
  let launched = 0;
  const r = await withSimctl(
    (base) => ({
      appInstalled: async (u, id) => {
        sw.setChatsOn(simDir, false, Date.now());
        sessions.endAllChats();
        return base.appInstalled(u, id);
      },
      launch: async (u, id) => {
        launched++;
        return base.launch(u, id);
      },
    }),
    () =>
      call("open", "s_a", {
        device: BOOTED,
        bundleId: "com.example.Feather",
      })
  );
  sw.setChatsOn(simDir, true, Date.now());
  assert.equal(r.body.code, "chats_off", JSON.stringify(r.body));
  assert.equal(launched, 0);
  sessions.endAllChats();
});

test("a chat stops only a simulator it started: never the owner's, nor another chat's", async () => {
  chatMac.resetChatMac();
  sessions.endAllChats();
  // The owner started this one from their page
  await simctlMod.simctl().boot(OFF);
  simctlMod.forgetDeviceList();
  started.markStarted(simDir, OFF, Date.now());
  let r = await call("stop", "s_a", { device: OFF });
  assert.deepEqual(r.body, {
    code: "not_ours",
    params: { device: "iPhone Air" },
  });
  // Chat B starts one; chat A may not stop it, chat B may
  r = await call("start", "s_b", { device: OFF2 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(started.readStarted(simDir)[OFF2]?.chat, "s_b");
  r = await call("stop", "s_a", { device: OFF2 });
  assert.equal(r.body.code, "not_ours");
  r = await call("stop", "s_b", { device: OFF2 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state, "shutdown");
  assert.equal(started.readStarted(simDir)[OFF2], undefined);
  // The owner's is still running and still marked as AgentOS's
  assert.ok(OFF in started.readStarted(simDir));
});

test("a stop that fails says so and keeps the start mark", async () => {
  chatMac.resetChatMac();
  sessions.endAllChats();
  simctlMod.forgetDeviceList();
  let r = await call("start", "s_c", { device: OFF2 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await withSimctl(
    () => ({
      shutdown: async () => ({
        code: 1,
        stdout: Buffer.alloc(0),
        stderr: "Unable to shutdown device",
      }),
    }),
    () => call("stop", "s_c", { device: OFF2 })
  );
  assert.equal(r.status, 502, JSON.stringify(r.body));
  assert.deepEqual(r.body, {
    code: "stop_failed",
    params: { device: "iPad Air" },
  });
  assert.equal(started.readStarted(simDir)[OFF2]?.chat, "s_c");
  // Asked again, it stops
  r = await call("stop", "s_c", { device: OFF2 });
  assert.equal(r.body.state, "shutdown", JSON.stringify(r.body));
});
