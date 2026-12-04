// A chat's pose and rotate on one live simulator (lib/sim/session.ts
// chatAct) with the fake helper: the same helper buttons the owner's panel
// presses, the same checks, and the screen's new size in the answer, which
// the chat's next tap then uses.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn as nodeSpawn } from "node:child_process";
import path from "node:path";
import { SimHelper } from "../../lib/sim/helper";
import {
  SimSession,
  type ChatCaller,
  type SessionDeps,
} from "../../lib/sim/session";
import { FAKE_BUILD } from "../../lib/sim/sessions";
import { StillLimiter } from "../../lib/sim/stills";
import { ChatLimiter, UnwatchedBudget } from "../../lib/sim/chat-rules";
import type { SimDisplay } from "../../lib/sim/displays";
import { BUTTON_CODES } from "../../lib/sim/wire";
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

const screen = (
  id: number,
  active: boolean,
  turn: 0 | 1 | 2 | 3 = 0
): SimDisplay => ({
  id,
  active,
  primary: id === 1,
  turn,
  width: 100,
  height: 200,
});

function makeSession(o: {
  mode: string[];
  displays?: (helpers: SimHelper[]) => SimDisplay[] | null;
  orient?: SessionDeps["orient"];
}) {
  const helpers: SimHelper[] = [];
  const screens: (number | undefined)[] = [];
  const usage: UsageLine[] = [];
  const deps: SessionDeps = {
    now: () => Date.now(),
    macName: () => "Mac Studio",
    ensureHelper: async () => FAKE_BUILD,
    startHelper: async (s) => {
      screens.push(s.screen);
      const h = await SimHelper.start({
        ...s,
        spawn: ((_b: string, args: string[], opts: object) =>
          nodeSpawn(process.execPath, [FAKE, ...o.mode, ...args], {
            ...opts,
            cwd: path.dirname(FAKE),
          })) as never,
        startTimeoutMs: 3000,
      });
      helpers.push(h);
      return h;
    },
    ...(o.displays ? { displays: async () => o.displays!(helpers) } : {}),
    ...(o.orient ? { orient: o.orient } : {}),
    listDevices: async () => [],
    screenshot: async () => null,
    shutdown: async () => {},
    settings: () => ({ keepMinutes: 2, most: 2 }),
    startedByAgentOS: () => false,
    forgetStarted: () => {},
    usage: (l) => usage.push(l),
    stillLimiter: new StillLimiter(100),
    onChange: () => {},
    onIdle: () => {},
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
      chatSettleMs: 2000,
      displaysMs: 100,
    },
  };
  const s = new SimSession(
    UDID,
    { name: "iPhone Duo", runtime: "iOS 27.1" },
    deps
  );
  return { s, helpers, screens, usage };
}

const caller = (): ChatCaller => ({
  session: "s_duo",
  title: "Duo check",
  hub: "Unraid",
  limiter: new ChatLimiter(),
  budget: new UnwatchedBudget(),
});

const pressed = (helpers: SimHelper[], name: keyof typeof BUTTON_CODES) =>
  helpers.some((h) =>
    h.stderrTail.includes(`in button ${BUTTON_CODES[name]}\n`)
  );

test("pose open on an iPhone Duo: the panel's pose-open, the helper moves to the inner screen, the answer and the next tap use its size", async () => {
  const { s, helpers, screens, usage } = makeSession({
    mode: ["stream", "pose", "duo"],
    // The inner screen lights once pose-open was pressed, as on the Mac
    displays: (hs) => {
      const open = pressed(hs, "pose-open");
      return [screen(1, !open), screen(3, open)];
    },
  });
  const c = caller();
  // Closed: the outer screen, 420 × 912 points
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 400, y: 900 }), {
    ok: true,
  });
  assert.deepEqual(
    await s.chatAct(c, { kind: "tap", x: 800, y: 1100 }),
    {
      code: "off_screen",
      params: { device: "iPhone Duo", points: { w: 420, h: 912 } },
    },
    "off the outer screen"
  );
  const r = await s.chatAct(c, { kind: "pose", pose: "open" });
  assert.deepEqual(r, { ok: true, points: { w: 820, h: 1180 } });
  assert.ok(pressed(helpers, "pose-open"), "pose-open (7) reached the helper");
  assert.deepEqual(screens, [1, 3], "a new helper on the inner screen");
  // The same point now lands on the inner screen
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 800, y: 1100 }), {
    ok: true,
  });
  await until(
    () => helpers[1].stderrTail.includes("in swipe"),
    "the tap reached the new helper"
  );
  // Counted as the owner's pose is: a button press in Recent use
  await until(
    () => usage.some((l) => l.kind === "hold"),
    "the hold ends",
    4000
  );
  const presses = usage
    .filter((l) => l.who === "chat" && l.kind === "button")
    .reduce((a, l) => a + l.n, 0);
  assert.equal(presses, 1);
  s.dispose();
});

test("pose on a one-screen device is refused, and nothing is pressed", async () => {
  const { s, helpers } = makeSession({
    mode: ["stream", "pose"],
    displays: () => [screen(1, true)],
  });
  const c = caller();
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 1, y: 1 }), {
    ok: true,
  });
  for (const pose of ["closed", "book", "open"] as const)
    assert.deepEqual(await s.chatAct(c, { kind: "pose", pose }), {
      code: "no_pose",
      params: { device: "iPhone Duo" },
    });
  await sleep(100);
  assert.ok(!helpers[0].stderrTail.includes("in button"), "no button");
  s.dispose();
});

test("rotate right then left: the panel's turn buttons from the lit screen, and the size turned", async () => {
  let turn: 0 | 1 = 0;
  const { s, helpers } = makeSession({
    mode: ["stream", "pose"],
    displays: (hs) => {
      // Turned right once turn-right was pressed; back once turn-portrait was
      const log = hs.map((h) => h.stderrTail).join("");
      const right = log.lastIndexOf(
        `in button ${BUTTON_CODES["turn-right"]}\n`
      );
      const up = log.lastIndexOf(
        `in button ${BUTTON_CODES["turn-portrait"]}\n`
      );
      turn = right > up ? 1 : 0;
      return [screen(1, true, turn)];
    },
  });
  const c = caller();
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 1, y: 1 }), {
    ok: true,
  });
  let r = await s.chatAct(c, { kind: "rotate", direction: "right" });
  assert.deepEqual(r, { ok: true, points: { w: 912, h: 420 } });
  assert.ok(pressed(helpers, "turn-right"), "turn-right (9)");
  // A tap on the turned picture: across is now the long side
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 900, y: 400 }), {
    ok: true,
  });
  // Left from a turn right: back upright (the panel's heldAfter)
  r = await s.chatAct(c, { kind: "rotate", direction: "left" });
  assert.deepEqual(r, { ok: true, points: { w: 420, h: 912 } });
  assert.ok(pressed(helpers, "turn-portrait"), "turn-portrait (8)");
  assert.equal(helpers.length, 1, "the same screen: no new helper");
  s.dispose();
});

test("rotate left from upright presses turn-left; a helper without turn buttons refuses rotate", async () => {
  {
    const { s, helpers } = makeSession({
      mode: ["stream", "pose"],
      displays: () => [screen(1, true)],
    });
    const c = caller();
    // Nothing changes on screen here: it waits its settle time, then says the size
    const r = await s.chatAct(c, { kind: "rotate", direction: "left" });
    assert.deepEqual(r, { ok: true, points: { w: 420, h: 912 } });
    assert.ok(pressed(helpers, "turn-left"), "turn-left (10)");
    s.dispose();
  }
  {
    const { s, helpers } = makeSession({ mode: ["stream"] });
    const c = caller();
    // No devicectl either: rotate can't be done here, and it says why
    assert.deepEqual(
      await s.chatAct(c, { kind: "rotate", direction: "right" }),
      { code: "no_rotate_here", params: { device: "iPhone Duo" } }
    );
    // devicectl unknown: a pose is left to what the helper offers, and this
    // one offers none
    assert.deepEqual(await s.chatAct(c, { kind: "pose", pose: "book" }), {
      code: "no_button",
      params: { device: "iPhone Duo" },
    });
    assert.ok(!helpers[0].stderrTail.includes("in button"));
    s.dispose();
  }
});

test("rotate on a helper with no turn buttons: devicectl gets the fixed way to hold it, and the size turns", async () => {
  const sent: string[] = [];
  let turn: 0 | 1 | 3 = 0;
  const { s, helpers } = makeSession({
    mode: ["stream"],
    displays: () => [screen(1, true, turn)],
    orient: async (udid, held, dev) => {
      assert.equal(udid, UDID);
      assert.equal(dev, "/Applications/Xcode.app/Contents/Developer");
      sent.push(held);
      turn = held === "turn-right" ? 1 : held === "turn-left" ? 3 : 0;
      return true;
    },
  });
  const c = caller();
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 1, y: 1 }), {
    ok: true,
  });
  assert.ok(s.buttons().includes("rotate-left"));
  let r = await s.chatAct(c, { kind: "rotate", direction: "right" });
  assert.deepEqual(r, { ok: true, points: { w: 912, h: 420 } });
  r = await s.chatAct(c, { kind: "rotate", direction: "left" });
  assert.deepEqual(r, { ok: true, points: { w: 420, h: 912 } });
  r = await s.chatAct(c, { kind: "rotate", direction: "left" });
  assert.deepEqual(r, { ok: true, points: { w: 912, h: 420 } });
  assert.deepEqual(sent, ["turn-right", "turn-portrait", "turn-left"]);
  assert.ok(!helpers[0].stderrTail.includes("in button"), "no helper button");
  // A direction that isn't left or right never reaches devicectl
  for (const direction of ["up", "down", "left; rm -rf /", ""])
    assert.deepEqual(
      await s.chatAct(caller(), {
        kind: "rotate",
        direction: direction as "left",
      }),
      { code: "no_rotate_here", params: { device: "iPhone Duo" } }
    );
  assert.equal(sent.length, 3);
  s.dispose();
});

test("rotate through devicectl that fails: rotate_failed once, then no_rotate_here, never retried", async () => {
  let calls = 0;
  const { s } = makeSession({
    mode: ["stream"],
    displays: () => [screen(1, true)],
    orient: async () => {
      calls++;
      return false;
    },
  });
  const c = caller();
  assert.deepEqual(await s.chatAct(c, { kind: "rotate", direction: "left" }), {
    code: "rotate_failed",
    params: { device: "iPhone Duo" },
  });
  assert.equal(calls, 1);
  assert.ok(!s.buttons().includes("rotate-left"), "the buttons go");
  assert.deepEqual(await s.chatAct(c, { kind: "rotate", direction: "left" }), {
    code: "no_rotate_here",
    params: { device: "iPhone Duo" },
  });
  assert.equal(calls, 1);
  // A devicectl that throws is the same refusal
  const t = makeSession({
    mode: ["stream"],
    displays: () => [screen(1, true)],
    orient: async () => {
      throw new Error("spawn xcrun ENOENT");
    },
  });
  assert.deepEqual(
    await t.s.chatAct(caller(), { kind: "rotate", direction: "right" }),
    { code: "rotate_failed", params: { device: "iPhone Duo" } }
  );
  s.dispose();
  t.s.dispose();
});

test("pose on a foldable the helper can't fold: no_pose_here; on one screen still no_pose", async () => {
  const { s, helpers } = makeSession({
    mode: ["stream"],
    displays: () => [screen(1, true), screen(3, false)],
  });
  const c = caller();
  for (const pose of ["closed", "book", "open"] as const)
    assert.deepEqual(await s.chatAct(c, { kind: "pose", pose }), {
      code: "no_pose_here",
      params: { device: "iPhone Duo" },
    });
  assert.ok(!s.buttons().some((b) => b.startsWith("pose-")), "no dead buttons");
  assert.ok(!helpers[0].stderrTail.includes("in button"));
  s.dispose();
  const one = makeSession({
    mode: ["stream"],
    displays: () => [screen(1, true)],
  });
  assert.deepEqual(
    await one.s.chatAct(caller(), { kind: "pose", pose: "open" }),
    { code: "no_pose", params: { device: "iPhone Duo" } }
  );
  one.s.dispose();
});
