// A chat using one live simulator (lib/sim/session.ts chatAct, chatShot,
// endChats) with the fake helper: the helper's life under a chat's hold,
// the owner always winning, the screenshot holds and the switch off.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn as nodeSpawn } from "node:child_process";
import path from "node:path";
import { SimHelper } from "../../lib/sim/helper";
import {
  SimSession,
  type ChatCaller,
  type SessionDeps,
  type ViewerSocket,
} from "../../lib/sim/session";
import { FAKE_BUILD } from "../../lib/sim/sessions";
import { StillLimiter } from "../../lib/sim/stills";
import { ChatLimiter, UnwatchedBudget } from "../../lib/sim/chat-rules";
import {
  parseServerMsg,
  type ServerMsg,
  type SimStateMsg,
  type ViewerHello,
} from "../../lib/sim/protocol";
import type { UsageLine } from "../../lib/sim/usage";

const FAKE = path.join(__dirname, "fixtures", "sim-helper", "fake-helper.mjs");
const UDID = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean, what: string, ms = 4000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`never ${what}`);
    await sleep(10);
  }
}

class FakeWs implements ViewerSocket {
  texts: ServerMsg[] = [];
  send(data: string | Uint8Array) {
    if (typeof data === "string") {
      const m = parseServerMsg(data);
      assert.ok(m, `the page can read ${data.slice(0, 200)}`);
      this.texts.push(m!);
    }
  }
  close() {}
  get state(): SimStateMsg | undefined {
    return [...this.texts]
      .reverse()
      .find((t): t is SimStateMsg => t.t === "state");
  }
}

function hello(id: string, o: Partial<ViewerHello> = {}): ViewerHello {
  return {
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
    ...o,
  };
}

function makeSession(o: { started?: boolean; keepMinutes?: 0 | 2 } = {}) {
  const helpers: SimHelper[] = [];
  const usage: UsageLine[] = [];
  const events: string[] = [];
  const clock = { shift: 0 };
  const deps: SessionDeps = {
    now: () => Date.now() + clock.shift,
    macName: () => "Mac Studio",
    ensureHelper: async () => FAKE_BUILD,
    startHelper: async (s) => {
      const h = await SimHelper.start({
        ...s,
        spawn: ((_b: string, args: string[], opts: object) =>
          nodeSpawn(process.execPath, [FAKE, "stream", ...args], {
            ...opts,
            cwd: path.dirname(FAKE),
          })) as never,
        startTimeoutMs: 3000,
      });
      helpers.push(h);
      return h;
    },
    listDevices: async () => [],
    screenshot: async () => null,
    shutdown: async (u) => {
      events.push(`shutdown ${u}`);
    },
    settings: () => ({ keepMinutes: o.keepMinutes ?? 2, most: 2 }),
    startedByAgentOS: () => o.started ?? false,
    forgetStarted: () => events.push("forget"),
    usage: (l) => usage.push(l),
    stillLimiter: new StillLimiter(100),
    onChange: () => {},
    onIdle: (u) => events.push(`idle ${u}`),
    timing: {
      helperStopMs: 300,
      tickMs: 50,
      stillsMs: 100,
      buildNoticeMs: 50,
      noticeMs: 200,
      usageFlushMs: 100_000,
      minuteMs: 100,
      chatHoldMs: 600,
      chatReadyMs: 3000,
    },
  };
  const s = new SimSession(
    UDID,
    { name: "iPhone Air", runtime: "iOS 27.1" },
    deps
  );
  return { s, helpers, usage, events, clock };
}

const caller = (session = "s_toolbar", title = "Toolbar fix"): ChatCaller => ({
  session,
  title,
  hub: "Unraid",
  limiter: new ChatLimiter(),
  budget: new UnwatchedBudget(),
});

const log = (h: SimHelper) => h.stderrTail;

test("a chat's tap with nobody watching starts the helper; the hold keeps it up, then it stops", async () => {
  const { s, helpers, usage, events } = makeSession();
  const c = caller();
  const r = await s.chatAct(c, { kind: "tap", x: 210, y: 456 });
  assert.deepEqual(r, { ok: true });
  assert.equal(helpers.length, 1);
  await until(
    () => log(helpers[0]).includes("in swipe 32768 32768 32768 32768 80"),
    "one atomic tap (a swipe that doesn't move)"
  );
  assert.ok(
    !log(helpers[0]).includes("in touch"),
    "no finger held between calls"
  );
  assert.equal(s.chatHeldNow(), true);
  assert.equal(s.chatHolder()?.title, "Toolbar fix");
  await sleep(400);
  assert.equal(helpers[0].exited, null, "still up within the hold");
  // off the screen: the size in points
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 420, y: 1 }), {
    code: "off_screen",
    params: { device: "iPhone Air", points: { w: 420, h: 912 } },
  });
  // a button it lacks: its own answer, the rest still works
  assert.deepEqual(await s.chatAct(c, { kind: "button", name: "lock" }), {
    code: "no_button",
    params: { device: "iPhone Air" },
  });
  assert.deepEqual(await s.chatAct(c, { kind: "button", name: "home" }), {
    ok: true,
  });
  assert.deepEqual(await s.chatAct(c, { kind: "type", text: "hello world!" }), {
    ok: true,
  });
  await until(() => log(helpers[0]).includes("in text 12"), "typed");
  await until(() => !s.chatHeldNow(), "the hold ends", 3000);
  await until(
    () => helpers[0].exited !== null,
    "the helper stops after the hold",
    3000
  );
  await until(() => events.includes(`idle ${UDID}`), "the session is idle");
  const hold = usage.find((l) => l.kind === "hold");
  assert.equal(hold?.who, "chat");
  assert.deepEqual(hold?.chat, {
    session: "s_toolbar",
    title: "Toolbar fix",
    hub: "Unraid",
  });
  const kinds = usage.filter((l) => l.who === "chat").map((l) => l.kind);
  assert.ok(kinds.includes("tap") && kinds.includes("type"), kinds.join());
  assert.ok(!JSON.stringify(usage).includes("hello world"), "no text kept");
  s.dispose();
});

test("the owner touches during a chat's long swipe: cancelled, taken over, then held off", async () => {
  const { s, helpers } = makeSession();
  const ws = new FakeWs();
  const A = "a".padEnd(16, "x");
  s.addViewer(ws, hello("a"), "link");
  await until(
    () => helpers.length === 1 && ws.state?.input.touch === true,
    "live"
  );
  const c = caller();
  const going = s.chatAct(c, {
    kind: "swipe",
    x: 200,
    y: 800,
    toX: 200,
    toY: 100,
    durationMs: 2000,
  });
  await until(
    () => ws.state?.driver.label === "Toolbar fix is driving",
    "the bar names the chat"
  );
  assert.equal(ws.state?.driver.hint, "From a chat on Unraid");
  assert.equal(ws.state?.driver.act, "take");
  s.onTouch(A, { phase: "down", x: 100, y: 100 });
  const r = await going;
  assert.equal("code" in r && r.code, "taken_over");
  assert.ok(
    "params" in r && r.params!.retryS! >= 14 && r.params!.retryS! <= 15
  );
  await until(
    () => log(helpers[0]).includes("in cancel 1"),
    "the swipe was cancelled"
  );
  s.onTouch(A, { phase: "up", x: 100, y: 100 });
  assert.equal(ws.state?.driver.label, "You are driving · Toolbar fix waits");
  assert.equal(ws.state?.driver.act, "give");
  // the next call is refused while the owner drives
  const next = await s.chatAct(c, { kind: "tap", x: 5, y: 5 });
  assert.deepEqual(next, { code: "owner_driving", params: { retryS: 30 } });
  const status = await helpers[0].status();
  assert.equal(typeof status.uptimeMs, "number");
  // Hand back: the chat may drive at once
  s.onMessage(A, { t: "drive", action: "give" });
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 5, y: 5 }), {
    ok: true,
  });
  assert.equal(ws.state?.driver.label, "Toolbar fix is driving");
  // Take over from the button: the same as touching
  s.onMessage(A, { t: "drive", action: "take" });
  assert.equal(ws.state?.driver.label, "You are driving · Toolbar fix waits");
  const held = await s.chatAct(c, { kind: "tap", x: 5, y: 5 });
  assert.equal("code" in held && held.code, "owner_driving");
  s.dispose();
});

test("a chat's screenshot: point size; refused while the owner drives and for 30 s after they type", async () => {
  const { s, helpers, clock } = makeSession();
  const c = caller();
  // no viewer, no helper yet: the tap starts it, then the picture
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 1, y: 1 }), {
    ok: true,
  });
  const shot = await s.chatShot(c);
  assert.ok("ok" in shot, JSON.stringify(shot));
  if ("ok" in shot) {
    assert.equal(shot.mime, "image/png");
    // the recorded still is smaller than the points: pixels, with the scale
    assert.equal(shot.unit, "pixels");
    assert.equal(shot.scale, Math.round((160 / 912) * 1000) / 1000);
  }
  const ws = new FakeWs();
  const A = "a".padEnd(16, "x");
  s.addViewer(ws, hello("a"), "link");
  await until(() => ws.state?.input.text === true, "live for the owner");
  s.onMessage(A, { t: "text", text: "hunter2" });
  const r = await s.chatShot(c);
  assert.deepEqual(r, { code: "owner_driving", params: { retryS: 30 } });
  s.onMessage(A, { t: "drive", action: "give" });
  const typed = await s.chatShot(c);
  assert.equal("code" in typed && typed.code, "owner_hold");
  assert.ok("params" in typed && typed.params!.retryS! > 25);
  clock.shift = 31_000;
  const later = await s.chatShot(c);
  assert.ok("ok" in later, JSON.stringify(later));
  // a picture taken while the owner touches is dropped. The first viewer
  // never acked its frames, so it would be dropped as stalled once the
  // clock jumps: a fresh viewer joins after the jump instead
  s.removeViewer(A, ws);
  clock.shift = 70_000;
  const ws2 = new FakeWs();
  const B = "b".padEnd(16, "x");
  s.addViewer(ws2, hello("b"), "link");
  await until(() => ws2.state?.input.touch === true, "live for the owner");
  const racing = s.chatShot(c);
  s.onTouch(B, { phase: "down", x: 1, y: 1 });
  const dropped = await racing;
  assert.equal("code" in dropped && dropped.code, "owner_driving");
  s.onTouch(B, { phase: "up", x: 1, y: 1 });
  void helpers;
  s.dispose();
});

test("two chats: the first keeps it; the switch off ends a chat's drive at once", async () => {
  const { s } = makeSession();
  const ws = new FakeWs();
  s.addViewer(ws, hello("a"), "link");
  await until(() => ws.state?.input.touch === true, "live");
  const a = caller("s_a", "Chat A");
  const b = caller("s_b", "Chat B");
  assert.deepEqual(await s.chatAct(a, { kind: "tap", x: 1, y: 1 }), {
    ok: true,
  });
  const r = await s.chatAct(b, { kind: "tap", x: 1, y: 1 });
  assert.equal("code" in r && r.code, "other_chat");
  assert.equal("params" in r && r.params!.device, "iPhone Air");
  assert.equal(ws.state?.driver.label, "Chat A is driving");
  s.endChats();
  assert.equal(ws.state?.driver.label, "No one is driving");
  assert.equal(s.chatHeldNow(), false);
  // the session still serves the owner
  assert.equal(ws.state?.input.touch, true);
  s.dispose();
});

test("the limits a chat can't raise apply on the device", async () => {
  const { s } = makeSession();
  const c = caller();
  const answers = [];
  for (let i = 0; i < 6; i++)
    answers.push(await s.chatAct(c, { kind: "button", name: "home" }));
  assert.ok(
    answers.some((a) => "code" in a && a.code === "rate"),
    JSON.stringify(answers)
  );
  s.dispose();
});

test("keep-alive never shuts down a device while a chat holds it", async () => {
  const { s, events } = makeSession({ started: true, keepMinutes: 2 });
  const c = caller();
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 1, y: 1 }), {
    ok: true,
  });
  s.startKeepAlive();
  // keep-alive is 2 "minutes" of 100 ms; the hold is 600 ms: tap through it
  for (let i = 0; i < 4; i++) {
    await sleep(150);
    await s.chatAct(c, { kind: "tap", x: 1, y: 1 });
  }
  assert.ok(!events.some((e) => e.startsWith("shutdown")), events.join());
  await until(
    () => events.some((e) => e.startsWith("shutdown")),
    "shut down after",
    4000
  );
  s.dispose();
});

const PNG_420x912 = (() => {
  const b = new Uint8Array(64);
  b.set([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48,
    0x44, 0x52, 0, 0, 1, 0xa4, 0, 0, 3, 0x90,
  ]);
  return b;
})();

test("unwatched time used up: a screenshot is refused too and the hold ends; one total per chat", async () => {
  const { s, clock, usage } = makeSession();
  (s as unknown as { deps: SessionDeps }).deps.shot = async () => PNG_420x912;
  const c = caller();
  const shot = await s.chatShot(c);
  assert.ok("ok" in shot, JSON.stringify(shot));
  assert.equal(s.chatHeldNow(), true);
  // looking holds the device: that time counts (the hold is 600 ms here)
  const before = c.budget.usedMs;
  clock.shift += 400;
  assert.ok("ok" in (await s.chatShot(c)));
  assert.ok(
    c.budget.usedMs - before >= 400,
    `counted ${c.budget.usedMs - before}`
  );
  c.budget.usedMs = 10 * 60_000;
  const tap = await s.chatAct(c, { kind: "tap", x: 10, y: 10 });
  assert.equal("code" in tap && tap.code, "unwatched");
  assert.equal(s.chatHeldNow(), false, "the hold ends at once");
  const ended = usage.find((l) => l.kind === "hold");
  assert.equal(ended?.why, "unwatched", "Recent use says why it stopped");
  const again = await s.chatShot(c);
  assert.equal("code" in again && again.code, "unwatched");
  assert.equal(s.chatHeldNow(), false, "a refused screenshot holds nothing");
  // the same chat's budget on another device: still used up
  const { s: other } = makeSession();
  const elsewhere = await other.chatShot(c);
  assert.equal("code" in elsewhere && elsewhere.code, "unwatched");
  // an owner watching gives it back
  const ws = new FakeWs();
  s.addViewer(ws, hello("a"), "link");
  await until(() => ws.state?.input.touch === true, "live");
  // the owner's bar says which chat stopped, and why
  assert.equal(
    ws.state?.driver.hint,
    "Toolbar fix stopped after 10 minutes with nobody watching"
  );
  assert.ok("ok" in (await s.chatShot(c)));
  other.dispose();
  s.dispose();
});

test("open and install go through the lock: never while the owner drives, holds or types, or another chat holds it", async () => {
  const { s, helpers } = makeSession();
  const ws = new FakeWs();
  const A = "a".padEnd(16, "x");
  s.addViewer(ws, hello("a"), "link");
  await until(
    () => helpers.length === 1 && ws.state?.input.text === true,
    "live"
  );
  const c = caller();
  let ran = 0;
  const job = async (recheck: () => unknown) => {
    const held = recheck();
    if (held) return held as { code: "taken_over" };
    ran++;
    return { done: true };
  };
  // the owner drives: refused, nothing runs
  s.onTouch(A, { phase: "down", x: 1, y: 1 });
  s.onTouch(A, { phase: "up", x: 1, y: 1 });
  const driving = await s.chatApp(c, job);
  assert.deepEqual(driving, { code: "owner_driving", params: { retryS: 30 } });
  // handed back, but within the hold after their input
  s.onMessage(A, { t: "text", text: "secret" });
  s.onMessage(A, { t: "drive", action: "give" });
  const typed = await s.chatApp(c, job);
  assert.equal("code" in typed && typed.code, "owner_hold");
  assert.equal(ran, 0);
  // later (the typing went in, the holds are over): allowed, and the
  // owner's bar names the chat while it runs
  const inner = s as unknown as { typing: boolean; textQueue: unknown[] };
  await until(() => !inner.typing && inner.textQueue.length === 0, "typed");
  (
    s as unknown as { drive: { lastOwnerType: number; lastOwnerInput: number } }
  ).drive.lastOwnerType = 0;
  (s as unknown as { drive: { lastOwnerInput: number } }).drive.lastOwnerInput =
    0;
  let seen = "";
  const ok = await s.chatApp(c, async (recheck) => {
    seen = ws.state?.driver.label ?? "";
    assert.equal(recheck(), null);
    ran++;
    return { done: true };
  });
  assert.deepEqual(ok, { done: true });
  assert.equal(seen, "Toolbar fix is driving");
  // another chat can't open its app on this device meanwhile
  const other = await s.chatApp(caller("s_other", "Other"), job);
  assert.equal("code" in other && other.code, "other_chat");
  // the owner touches while it works: the step that changes the screen is refused
  const late = await s.chatApp(c, async (recheck) => {
    s.onTouch(A, { phase: "down", x: 1, y: 1 });
    const held = recheck();
    if (held) return held;
    ran++;
    return { done: true };
  });
  assert.equal("code" in late && late.code, "taken_over");
  s.onTouch(A, { phase: "up", x: 1, y: 1 });
  assert.equal(ran, 1);
  s.dispose();
});
