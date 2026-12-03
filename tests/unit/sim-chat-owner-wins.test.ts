/**
 * A chat's calls on the Mac (app/api/link/inbox/sim/[op], lib/sim/chat-mac.ts)
 * against the owner: opening or installing an app goes through the same
 * driving lock as a tap, a chat's unwatched time is one total on this Mac,
 * a chat's calls go one at a time, and starts go one after another so Most
 * at once holds.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ViewerSocket } from "../../lib/sim/session";
import {
  parseServerMsg,
  type ServerMsg,
  type SimStateMsg,
  type ViewerHello,
} from "../../lib/sim/protocol";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-simowner-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

const BOOTED = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";
const OFF = "C27E077A-EB5C-4588-99A7-0567DA63FCEB";
const OFF2 = "D27E077A-EB5C-4588-99A7-0567DA63FCEB";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Post = (
  r: Request,
  c: { params: Promise<{ op: string }> }
) => Promise<Response>;
let inbox: Post;
let sessions: typeof import("../../lib/sim/sessions");
let simctlMod: typeof import("../../lib/sim/simctl");
let chatMac: typeof import("../../lib/sim/chat-mac");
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
    sim: { on: true, keepMinutes: 10, most: 2 },
  };
  inbox = (await import("../../app/api/link/inbox/sim/[op]/route")).POST;
  sessions = await import("../../lib/sim/sessions");
  simctlMod = await import("../../lib/sim/simctl");
  chatMac = await import("../../lib/sim/chat-mac");
  const sw = await import("../../lib/sim/chat-switch");
  sw.setChatsOn(platform.simHome(), true, Date.now());
  // An app on the running simulator, as an earlier install left it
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
        chat: { session, title: session === "s_a" ? "Chat A" : "Chat B" },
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

class FakeWs implements ViewerSocket {
  texts: ServerMsg[] = [];
  send(data: string | Uint8Array) {
    if (typeof data === "string") {
      const m = parseServerMsg(data);
      if (m) this.texts.push(m);
    }
  }
  close() {}
  get state(): SimStateMsg | undefined {
    return [...this.texts]
      .reverse()
      .find((t): t is SimStateMsg => t.t === "state");
  }
}

const hello = (id: string): ViewerHello => ({
  t: "hello",
  v: 1,
  viewer: id.padEnd(16, "x"),
  codecs: ["jpeg"],
  h264Max: 0,
  screen: { w: 390, h: 844, dpr: 3 },
  client: "phone",
  pref: "auto",
  net: "wifi",
  visible: true,
});

async function until(check: () => boolean, what: string, ms = 4000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`never ${what}`);
    await sleep(10);
  }
}

const OPEN = { device: BOOTED, bundleId: "com.example.Feather" };

test("open: refused while the owner drives, for this chat and another; allowed later, and the bar names the chat", async () => {
  const s = sessions.sessionFor({
    udid: BOOTED,
    name: "iPhone 17 Pro",
    runtime: "iOS 27.1",
    state: "booted",
  } as never);
  const ws = new FakeWs();
  const A = "o".padEnd(16, "x");
  s.addViewer(ws, hello("o"), "link");
  await until(() => ws.state?.input.touch === true, "live");
  s.onTouch(A, { phase: "down", x: 1, y: 1 });
  s.onTouch(A, { phase: "up", x: 1, y: 1 });
  for (const who of ["s_a", "s_b"]) {
    const r = await call("open", who, OPEN);
    assert.equal(r.status, 429, JSON.stringify(r.body));
    assert.equal(r.body.code, "owner_driving");
  }
  const tap = await call("tap", "s_a", { device: BOOTED, x: 1, y: 1 });
  assert.equal(tap.body.code, "owner_driving");
  // Hand back: still within the owner's hold after their touch
  s.onMessage(A, { t: "drive", action: "give" });
  // ...a hand back clears the touch hold, so the chat may open it now
  const ok = await call("open", "s_a", OPEN);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ws.state?.driver.label, "Chat A is driving");
  // the other chat can't open its app on the device the first one holds
  const other = await call("open", "s_b", OPEN);
  assert.equal(other.body.code, "other_chat");
  // install while the owner drives: refused before anything is read
  link.__agentosLinkClient = {
    agents: true,
    commands: true,
    sim: { on: true, keepMinutes: 10, most: 2 },
  };
  s.onTouch(A, { phase: "down", x: 1, y: 1 });
  s.onTouch(A, { phase: "up", x: 1, y: 1 });
  const inst = await call("install", "s_a", {
    device: BOOTED,
    install: {
      run: "cmd_1a2b3c4d5e6f",
      n: 0,
      sha256: "0".repeat(64),
      path: "build/Feather.app",
    },
  });
  assert.equal(inst.body.code, "owner_driving");
  link.__agentosLinkClient = {
    agents: true,
    commands: false,
    sim: { on: true, keepMinutes: 10, most: 2 },
  };
  // handed back before the owner leaves: the next tests start clear
  s.onMessage(A, { t: "drive", action: "give" });
  s.removeViewer(A, ws);
  sessions.endAllChats();
});

test("many other chats never clear a chat's used-up unwatched time", async () => {
  chatMac.resetChatMac();
  sessions.endAllChats();
  const reg = () =>
    (
      globalThis as unknown as {
        __agentosSimChatMac: { budgets: Map<string, { usedMs: number }> };
      }
    ).__agentosSimChatMac;
  // Its budget is made with its first call, whatever the call gives
  await call("screenshot", "s_a", { device: BOOTED });
  reg().budgets.get("s_a")!.usedMs = 10 * 60_000;
  const blocked = await call("screenshot", "s_a", { device: BOOTED });
  assert.equal(blocked.body.code, "unwatched");
  for (let i = 0; i < 450; i++)
    await call("stop", `s_x${i}`, { device: BOOTED });
  assert.ok(reg().budgets.get("s_a"), "s_a's budget is kept");
  assert.ok(reg().budgets.size <= 101, `size ${reg().budgets.size}`);
  await sleep(1100);
  const again = await call("screenshot", "s_a", { device: BOOTED });
  assert.equal(again.body?.code, "unwatched", JSON.stringify(again.body));
  sessions.endAllChats();
});

test("a flood of chat calls asks simctl for the list at most about once a second", async () => {
  chatMac.resetChatMac();
  sessions.endAllChats();
  const base = simctlMod.simctl();
  let lists = 0;
  simctlMod.setSimctl({
    ...base,
    list: () => {
      lists++;
      return base.list();
    },
  });
  try {
    const t0 = Date.now();
    for (let i = 0; i < 40; i++) {
      await call("list", `s_l${i % 4}`);
      await call("stop", `s_l${i % 4}`, { device: BOOTED });
    }
    const secs = Math.ceil((Date.now() - t0) / 1000);
    assert.ok(lists <= secs + 1, `${lists} lists in ${secs} s`);
    // One chat listing over and over is held to its own pace
    chatMac.resetChatMac();
    const codes: (number | string)[] = [];
    for (let i = 0; i < 40; i++) {
      const r = await call("list", "s_a");
      codes.push(r.body.code ?? r.status);
    }
    assert.ok(codes.includes("rate"), codes.join());
    assert.ok(codes.filter((c) => c === 200).length <= 30, codes.join());
  } finally {
    simctlMod.setSimctl(base);
  }
});

test("unwatched time is one total for a chat on this Mac, every device together", async () => {
  chatMac.resetChatMac();
  sessions.endAllChats();
  const shot = await call("screenshot", "s_a", { device: BOOTED });
  assert.equal(shot.status, 200);
  const reg = (
    globalThis as unknown as {
      __agentosSimChatMac: {
        budgets: Map<string, { usedMs: number }>;
        lastDevice: Map<string, unknown>;
      };
    }
  ).__agentosSimChatMac;
  const b = reg.budgets.get("s_a");
  assert.ok(b, [...reg.budgets.keys()].join());
  b!.usedMs = 10 * 60_000;
  const again = await call("screenshot", "s_a", { device: BOOTED });
  assert.equal(again.body.code, "unwatched");
  assert.equal(sessions.chatUsing(BOOTED), null, "its hold ended");
  sessions.endAllChats();
});

test("a chat's calls go one at a time; starts go one after another so Most at once holds", async () => {
  chatMac.resetChatMac();
  sessions.endAllChats();
  // one chat, two starts at once: one runs, the other is busy
  const [a, b] = await Promise.all([
    call("start", "s_a", { device: OFF }),
    call("start", "s_a", { device: OFF2 }),
  ]);
  assert.deepEqual(
    [a.status, b.status].sort(),
    [200, 429],
    JSON.stringify([a.body, b.body])
  );
  assert.equal([a, b].find((r) => r.status === 429)!.body.code, "busy");
  const list = await call("list", "s_a");
  assert.equal(list.body.running, 2, "Most at once is 2");
  // one after the other, while the first is still starting: one device
  const first = [a, b].find((r) => r.status === 200)!.body.device.udid;
  const second = first === OFF ? OFF2 : OFF;
  const next = await call("start", "s_a", { device: second });
  assert.equal(next.body.code, "one_device", JSON.stringify(next.body));
  // two chats starting the last one each: at most Most at once run
  const started = [a, b].find((r) => r.status === 200)!.body.device.udid;
  await simctlMod.simctl().shutdown(started);
  simctlMod.forgetDeviceList();
  chatMac.resetChatMac();
  const [c, d] = await Promise.all([
    call("start", "s_a", { device: OFF }),
    call("start", "s_b", { device: OFF2 }),
  ]);
  const codes = [c, d].map((r) => r.body.code ?? r.status).sort();
  assert.deepEqual(codes, [200, "most"], JSON.stringify([c.body, d.body]));
});

test("a chat can't tap or type while the owner's typed text still goes in, even after Hand back", async () => {
  chatMac.resetChatMac();
  sessions.endAllChats();
  const s = sessions.sessionFor({
    udid: BOOTED,
    name: "iPhone 17 Pro",
    runtime: "iOS 27.1",
    state: "booted",
  } as never);
  const ws = new FakeWs();
  const A = "o".padEnd(16, "x");
  s.addViewer(ws, hello("o"), "link");
  await until(() => ws.state?.input.touch === true, "live");
  const inner = s as unknown as { typing: boolean; textQueue: unknown[] };
  // A long text from the owner's page goes in piece by piece
  s.onMessage(A, { t: "text", text: "a".repeat(900) });
  await until(() => inner.typing, "typing");
  s.onMessage(A, { t: "drive", action: "give" });
  for (const [op, extra] of [
    ["tap", { device: BOOTED, x: 10, y: 10 }],
    ["swipe", { device: BOOTED, x: 10, y: 10, toX: 20, toY: 20 }],
    ["button", { device: BOOTED, button: "home" }],
    ["type", { device: BOOTED, text: "zz" }],
    ["open", OPEN],
  ] as const) {
    const r = await call(op, "s_a", extra);
    assert.equal(r.status, 429, `${op} ${JSON.stringify(r.body)}`);
    assert.equal(r.body.code, "owner_hold", op);
    assert.ok(r.body.params.retryS >= 1, op);
  }
  assert.ok(
    inner.typing || inner.textQueue.length > 0,
    "the owner's text still goes in"
  );
  assert.notEqual(ws.state?.driver.label, "Chat A is driving");
  // Once the owner's text is in, the chat may tap (they handed back)
  await until(
    () => !inner.typing && inner.textQueue.length === 0,
    "typed",
    60_000
  );
  const ok = await call("tap", "s_a", { device: BOOTED, x: 10, y: 10 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  s.removeViewer(A, ws);
  sessions.endAllChats();
});
