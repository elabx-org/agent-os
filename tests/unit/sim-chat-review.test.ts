// A chat on one live simulator (lib/sim/session.ts chatAct, chatShot) with
// the fake helper: chats turned off mid-call, a turned screen, the lit screen
// read while only a chat holds it, a screenshot before the helper is up, and
// a failed action letting go of the screen.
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
import type { SimDisplay } from "../../lib/sim/displays";
import { decodePng, encodePng } from "../../lib/sim/png";
import {
  parseServerMsg,
  type ServerMsg,
  type SimStateMsg,
  type ViewerHello,
} from "../../lib/sim/protocol";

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

const display = (id: number, turn: 0 | 1 | 2 | 3): SimDisplay => ({
  id,
  active: true,
  primary: true,
  turn,
  width: 1260,
  height: 2736,
});

function makeSession(
  o: {
    displays?: () => SimDisplay[] | null;
    shot?: () => Uint8Array | null;
  } = {}
) {
  const helpers: SimHelper[] = [];
  const screens: (number | undefined)[] = [];
  const deps: SessionDeps = {
    now: () => Date.now(),
    macName: () => "Mac Studio",
    ensureHelper: async () => FAKE_BUILD,
    startHelper: async (s) => {
      screens.push(s.screen);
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
    ...(o.displays ? { displays: async () => o.displays!() } : {}),
    listDevices: async () => [],
    screenshot: async () => null,
    ...(o.shot ? { shot: async () => o.shot!() } : {}),
    shutdown: async () => {},
    settings: () => ({ keepMinutes: 2, most: 2 }),
    startedByAgentOS: () => false,
    forgetStarted: () => {},
    usage: () => {},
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
      chatHoldMs: 5000,
      chatReadyMs: 3000,
      displaysMs: 100,
    },
  };
  const s = new SimSession(
    UDID,
    { name: "iPhone Air", runtime: "iOS 27.1" },
    deps
  );
  return { s, helpers, screens };
}

const caller = (session = "s_a", title = "Chat A"): ChatCaller => ({
  session,
  title,
  hub: "Unraid",
  limiter: new ChatLimiter(),
  budget: new UnwatchedBudget(),
});

const inner = (s: SimSession) =>
  s as unknown as {
    screen: SimDisplay | null;
    helper: SimHelper | null;
    drive: { driver: { kind: string } };
  };

test("chats turned off while a chat's first tap waits for the helper: nothing is pressed", async () => {
  const { s, helpers } = makeSession();
  const going = s.chatAct(caller(), { kind: "tap", x: 10, y: 10 });
  // The helper is still starting: the owner turns chats off
  await sleep(5);
  s.endChats();
  const r = await going;
  assert.deepEqual(r, { code: "chats_off" });
  await sleep(200);
  for (const h of helpers)
    assert.ok(!h.stderrTail.includes("in swipe"), "no tap reached the helper");
  assert.equal(s.chatHeldNow(), false);
  s.dispose();
});

test("chats turned off while a screenshot is taken: the chat gets no picture", async () => {
  const { s } = makeSession();
  // The helper up first, through a tap
  assert.deepEqual(
    await s.chatAct(caller(), { kind: "button", name: "home" }),
    {
      ok: true,
    }
  );
  const going = s.chatShot(caller());
  s.endChats();
  assert.deepEqual(await going, { code: "chats_off" });
  s.dispose();
});

test("a first screenshot brings the helper up and gives the device's own scale, not simctl's 3", async () => {
  // simctl's still says 3 pixels a point whatever the device
  const big = encodePng({
    width: 30,
    height: 60,
    data: new Uint8Array(30 * 60 * 4).fill(200),
  });
  const { s, helpers } = makeSession({ shot: () => big });
  const shot = await s.chatShot(caller());
  assert.ok("ok" in shot, JSON.stringify(shot));
  assert.equal(helpers.length, 1, "the helper was started");
  if ("ok" in shot) {
    // The live still: its long side over the screen's 912 points
    assert.equal(shot.unit, "pixels");
    assert.equal(shot.scale, Math.round((160 / 912) * 1000) / 1000);
  }
  s.dispose();
});

test("a turned screen: the screenshot stands upright and the chat's taps are turned back", async () => {
  const { s, helpers } = makeSession();
  const c = caller();
  assert.deepEqual(await s.chatAct(c, { kind: "button", name: "home" }), {
    ok: true,
  });
  const flat = await s.chatShot(c);
  assert.ok("ok" in flat, JSON.stringify(flat));
  // The lit screen is drawn a quarter turn round (the Duo's inner screen)
  inner(s).screen = display(0, 1);
  await sleep(1100);
  const turned = await s.chatShot(c);
  assert.ok("ok" in turned, JSON.stringify(turned));
  if (!("ok" in flat) || !("ok" in turned)) return;
  assert.equal(turned.width, flat.height);
  assert.equal(turned.height, flat.width);
  assert.equal(turned.scale, flat.scale);
  const a = decodePng(flat.data)!;
  const b = decodePng(turned.data)!;
  assert.ok(a && b, "both are PNGs");
  // Turned clockwise: the unturned picture's top left is now the top right
  const px = (img: typeof a, x: number, y: number) =>
    Array.from(
      img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)
    );
  for (const [x, y] of [
    [0, 0],
    [5, 17],
    [a.width - 1, a.height - 1],
  ])
    assert.deepEqual(px(b, a.height - 1 - y, x), px(a, x, y), `${x},${y}`);
  // Off the screen: the upright size in points
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 1, y: 421 }), {
    code: "off_screen",
    params: { device: "iPhone Air", points: { w: 912, h: 420 } },
  });
  // The upright picture's top right is the unturned screen's top left
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 911, y: 0 }), {
    ok: true,
  });
  await until(
    () => helpers[0].stderrTail.includes("in swipe 0 72 0 72 80"),
    "the tap turned back onto the unturned screen"
  );
  s.dispose();
});

test("only a chat holds it: the lit screen is still read, and a new one restarts the helper", async () => {
  let lit = [display(0, 0)];
  const { s, helpers, screens } = makeSession({ displays: () => lit });
  const c = caller();
  assert.deepEqual(await s.chatAct(c, { kind: "button", name: "home" }), {
    ok: true,
  });
  assert.equal(s.viewerCount, 0);
  // The same screen turned: noted for the chat's pictures and taps
  lit = [display(0, 1)];
  await until(() => inner(s).screen?.turn === 1, "the new turn read");
  // Another screen lit (the Duo unfolded): the helper moves to it
  lit = [display(1, 1)];
  await until(() => helpers.length === 2, "the helper restarted");
  await until(() => inner(s).helper !== null, "the new helper is up");
  assert.equal(screens.at(-1), 1);
  assert.deepEqual(await s.chatAct(c, { kind: "button", name: "home" }), {
    ok: true,
  });
  s.dispose();
});

test("a chat's action the helper refuses lets go of the screen: the owner's next touch works", async () => {
  const { s } = makeSession();
  const ws = new FakeWs();
  const A = "o".padEnd(16, "x");
  s.addViewer(ws, hello("o"), "link");
  await until(() => ws.state?.input.touch === true, "live");
  const c = caller();
  const h = inner(s).helper!;
  h.swipe = async () => {
    throw Object.assign(new Error("busy"), { code: "busy" });
  };
  const r = await s.chatAct(c, { kind: "tap", x: 10, y: 10 });
  assert.equal("code" in r && r.code, "busy");
  assert.notEqual(inner(s).drive.driver.kind, "chat");
  assert.notEqual(ws.state?.driver.label, "Chat A is driving");
  // The owner's touch drives at once
  s.onTouch(A, { phase: "down", x: 1, y: 1 });
  s.onTouch(A, { phase: "up", x: 1, y: 1 });
  assert.equal(inner(s).drive.driver.kind, "owner");
  s.removeViewer(A, ws);
  s.dispose();
});

test("no live helper: simctl's still is made the point size the last helper gave, or the device's usual scale", async () => {
  // 2 pixels a point of the fake's 420 x 912 point screen
  const full = encodePng({
    width: 840,
    height: 1824,
    data: new Uint8Array(840 * 1824 * 4).fill(255),
  });
  const { s } = makeSession({ shot: () => full });
  const c = caller();
  assert.deepEqual(await s.chatAct(c, { kind: "button", name: "home" }), {
    ok: true,
  });
  // The helper gives up: only simctl's still is left
  const gone = s as unknown as { stopHelper(): Promise<void>; lost: boolean };
  await gone.stopHelper();
  gone.lost = true;
  const shot = await s.chatShot(c);
  assert.ok("ok" in shot, JSON.stringify(shot));
  if ("ok" in shot) {
    assert.deepEqual([shot.width, shot.height], [420, 912]);
    assert.equal(shot.unit, "points");
    assert.equal(shot.scale, 1);
  }
  s.dispose();
  // Never seen live: an iPad's still is 2 pixels a point, not 3
  const small = encodePng({
    width: 100,
    height: 150,
    data: new Uint8Array(100 * 150 * 4).fill(255),
  });
  const ipad = makeSession({ shot: () => small });
  const lost = ipad.s as unknown as {
    lost: boolean;
    device: { name: string };
  };
  lost.lost = true;
  lost.device.name = "iPad Air 11-inch (M3)";
  const pic = await ipad.s.chatShot(caller());
  assert.ok("ok" in pic, JSON.stringify(pic));
  if ("ok" in pic) {
    assert.equal(pic.unit, "pixels");
    assert.equal(pic.scale, 2);
  }
  ipad.s.dispose();
});
