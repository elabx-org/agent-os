/**
 * A chat's pose, rotate and list on the Mac (app/api/link/inbox/sim/[op],
 * lib/sim/chat-mac.ts) against the rig's fake Mac: the same switches and
 * holds as every other op, a pose only on a two-screen simulator, the new
 * size in the answer, and the list's never used.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-simpose-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

const DUO = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";
const AIR = "C27E077A-EB5C-4588-99A7-0567DA63FCEB";
const NEW = "D27E077A-EB5C-4588-99A7-0567DA63FCEB";
const OLD = "E27E077A-EB5C-4588-99A7-0567DA63FCEB";

/** devicectl's entry for one screen */
const display = (displayId: number, active: boolean) => ({
  displayId,
  active,
  primary: displayId === 1,
  currentOrientation: "rot0",
  nativeSize: displayId === 1 ? [1260, 2736] : [2460, 3540],
});

type Post = (
  r: Request,
  c: { params: Promise<{ op: string }> }
) => Promise<Response>;
let inbox: Post;
let platform: typeof import("../../lib/sim/platform");
let sessions: typeof import("../../lib/sim/sessions");
let chatMac: typeof import("../../lib/sim/chat-mac");
let sw: typeof import("../../lib/sim/chat-switch");
let simDir = "";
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
        udid: DUO,
        name: "iPhone Duo",
        runtime: "iOS 27.1",
        state: "Booted",
        displays: [display(1, true), display(3, false)],
      },
      {
        udid: AIR,
        name: "iPhone Air",
        runtime: "iOS 27.1",
        state: "Booted",
        displays: [display(1, true)],
      },
      {
        udid: NEW,
        name: "iPad Air",
        runtime: "iOS 27.1",
        state: "Shutdown",
        used: false,
      },
      { udid: OLD, name: "iPhone 17", runtime: "iOS 27.1", state: "Shutdown" },
    ],
    helper: [path.join(recorded, "fake-helper.mjs"), "stream", "pose", "duo"],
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
  chatMac = await import("../../lib/sim/chat-mac");
  sw = await import("../../lib/sim/chat-switch");
  simDir = platform.simHome();
  sw.setChatsOn(simDir, true, Date.now());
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
  return { status: r.status, body: await r.json() };
};

const duoDevice = () =>
  platform.fakeSim()!.devices.find((d) => d.udid === DUO)!;

test("pose and rotate refused like every other op: chats off, sessions off, bad values, not running", async () => {
  chatMac.resetChatMac();
  sw.setChatsOn(simDir, false, Date.now());
  let r = await call("pose", "s_a", { device: DUO, pose: "open" });
  assert.deepEqual(r, { status: 403, body: { code: "chats_off" } });
  r = await call("rotate", "s_a", { device: DUO, direction: "left" });
  assert.equal(r.body.code, "chats_off");
  sw.setChatsOn(simDir, true, Date.now());
  link.__agentosLinkClient!.agents = false;
  r = await call("pose", "s_a", { device: DUO, pose: "open" });
  assert.equal(r.body.code, "agents_off");
  link.__agentosLinkClient!.agents = true;
  link.__agentosLinkClient!.sim = { on: false, keepMinutes: 10, most: 3 };
  r = await call("rotate", "s_a", { device: DUO, direction: "right" });
  assert.equal(r.body.code, "sim_off");
  link.__agentosLinkClient!.sim = { on: true, keepMinutes: 10, most: 3 };
  for (const extra of [
    { device: DUO, pose: "sideways" },
    { device: DUO, pose: 6 },
    { device: DUO },
    { device: DUO, pose: "open", x: 1 },
  ]) {
    r = await call("pose", "s_a", extra);
    assert.deepEqual(r, { status: 400, body: { code: "bad_request" } });
  }
  r = await call("rotate", "s_a", { device: DUO, direction: 1 });
  assert.equal(r.body.code, "bad_request");
  r = await call("pose", "s_a", { device: NEW, pose: "open" });
  assert.deepEqual(r.body, {
    code: "not_running",
    params: { device: "iPad Air" },
  });
  assert.equal(sessions.chatUsing(DUO), null, "no hold was taken");
});

test("pose on a one-screen simulator: no_pose", async () => {
  chatMac.resetChatMac();
  sessions.endAllChats();
  const r = await call("pose", "s_air", { device: AIR, pose: "book" });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.deepEqual(r.body, {
    code: "no_pose",
    params: { device: "iPhone Air" },
  });
  sessions.endAllChats();
});

test("pose open on the Duo: the new size in points; another chat waits; one device per chat", async () => {
  chatMac.resetChatMac();
  sessions.endAllChats();
  const going = call("pose", "s_duo", { device: DUO, pose: "open" });
  // The Mac unfolds: the inner screen lights
  setTimeout(() => {
    duoDevice().displays = [display(1, false), display(3, true)];
  }, 300);
  let r = await going;
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, {
    ok: true,
    device: { udid: DUO, name: "iPhone Duo" },
    points: { w: 820, h: 1180 },
  });
  assert.equal(sessions.chatUsing(DUO)?.session, "s_duo");
  // Another chat while this one holds it
  r = await call("rotate", "s_other", { device: DUO, direction: "left" });
  assert.equal(r.body.code, "other_chat", JSON.stringify(r.body));
  // This chat on a second device at once
  r = await call("rotate", "s_duo", { device: AIR, direction: "left" });
  assert.deepEqual(r.body, {
    code: "one_device",
    params: { device: "iPhone Duo" },
  });
  // A tap that fits only the inner screen lands
  r = await call("tap", "s_duo", { device: DUO, x: 800, y: 1100 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  sessions.endAllChats();
});

test("list: never used only on the one never started; held by is the hub's to word", async () => {
  chatMac.resetChatMac();
  const r = await call("list", "s_list");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const by = Object.fromEntries(
    (r.body.simulators as { udid: string; neverUsed?: boolean }[]).map((s) => [
      s.udid,
      s,
    ])
  );
  assert.equal(by[NEW].neverUsed, true);
  for (const u of [DUO, AIR, OLD]) assert.ok(!("neverUsed" in by[u]), u);
});
