// A ring where a chat tapped: the Mac tells the owner's watching pages
// where a chat's tap or swipe lands (lib/sim/session.ts chatAct, the "mark"
// message), the page reads it (lib/sim/protocol.ts parseServerMsg) and
// places it on the picture (lib/sim/client/marks.ts). The owner's own
// touches and a chat's typing ring nothing.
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
import {
  ChatLimiter,
  UnwatchedBudget,
  chatMark,
  swipeSpec,
  tapSpec,
} from "../../lib/sim/chat-rules";
import {
  MARKS_MAX,
  RING_MS,
  TRAIL_AFTER_MS,
  addMark,
  placeMark,
  ringFrames,
} from "../../lib/sim/client/marks";
import {
  parseServerMsg,
  type ServerMsg,
  type SimMarkMsg,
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

const marksOf = (ws: FakeWs) =>
  ws.texts.filter((t): t is SimMarkMsg => t.t === "mark");

test("the page reads a mark, and only a well-formed one", () => {
  const good = {
    t: "mark",
    kind: "swipe",
    x: 0,
    y: 65535,
    toX: 100,
    toY: 200,
    ms: 300,
  };
  assert.deepEqual(parseServerMsg(JSON.stringify(good)), good);
  for (const bad of [
    { ...good, kind: "press" },
    { ...good, x: -1 },
    { ...good, y: 65536 },
    { ...good, toX: 1.5 },
    { ...good, toY: "3" },
    { ...good, ms: 10_001 },
    { ...good, ms: undefined },
  ])
    assert.equal(
      parseServerMsg(JSON.stringify(bad)),
      null,
      JSON.stringify(bad)
    );
  // Extra fields are dropped, never passed on
  const extra = parseServerMsg(JSON.stringify({ ...good, html: "<b>" }));
  assert.equal(extra && "html" in extra, false);
});

test("chatMark: a tap stays put, a swipe carries its end and time", () => {
  assert.deepEqual(chatMark("tap", tapSpec({ x: 10, y: 20 })), {
    t: "mark",
    kind: "tap",
    x: 10,
    y: 20,
    toX: 10,
    toY: 20,
    ms: 0,
  });
  const sw = chatMark("swipe", swipeSpec({ x: 1, y: 2 }, { x: 3, y: 4 }, 400));
  assert.equal(sw.toX, 3);
  assert.equal(sw.toY, 4);
  assert.equal(sw.ms, 400);
  // what it makes the page can always read
  assert.deepEqual(parseServerMsg(JSON.stringify(sw)), sw);
});

test("placing a mark on the picture, the newest few, the frames", () => {
  const tap = placeMark(
    { t: "mark", kind: "tap", x: 65535, y: 0, toX: 1, toY: 1, ms: 0 },
    { w: 200, h: 400 },
    1
  );
  assert.deepEqual(
    [tap.x, tap.y, tap.toX, tap.toY, tap.lifeMs, tap.moveMs],
    [200, 0, 200, 0, RING_MS, 0]
  );
  const swipe = placeMark(
    {
      t: "mark",
      kind: "swipe",
      x: 32768,
      y: 65535,
      toX: 32768,
      toY: 0,
      ms: 9000,
    },
    { w: 100, h: 100 },
    2
  );
  assert.equal(swipe.y, 100);
  assert.equal(swipe.toY, 0);
  // a long swipe is shown moving for 2 s at most, then fades
  assert.equal(swipe.moveMs, 2000);
  assert.equal(swipe.lifeMs, 2000 + TRAIL_AFTER_MS);
  let list: ReturnType<typeof addMark> = [];
  for (let i = 0; i < MARKS_MAX + 3; i++)
    list = addMark(list, { ...tap, id: i });
  assert.equal(list.length, MARKS_MAX);
  assert.equal(list[0].id, 3, "the oldest go first");
  // reduced motion: it never grows or moves, it only fades
  for (const m of [tap, swipe]) {
    const f = ringFrames(m, true);
    assert.equal(new Set(f.map((k) => k.transform)).size, 1);
    assert.ok(f.every((k) => !String(k.transform).includes("scale")));
    assert.ok((f[0].opacity as number) > (f.at(-1)!.opacity as number));
  }
  // with motion a tap's ring grows, a swipe's follows its finger
  assert.ok(String(ringFrames(tap, false)[1].transform).includes("scale(1.6)"));
  const moving = ringFrames(swipe, false);
  assert.ok(String(moving[0].transform).includes("translate(50px, 100px)"));
  assert.ok(String(moving[1].transform).includes("translate(50px, 0px)"));
});

test("a chat's tap and swipe ring on every watching page; the owner's touch and a chat's typing don't", async () => {
  const { s, helpers } = makeSession();
  const a = new FakeWs();
  const b = new FakeWs();
  s.addViewer(a, hello("a"), "link");
  s.addViewer(b, hello("b"), "local");
  await until(
    () => helpers.length === 1 && a.state?.input.touch === true,
    "live"
  );
  const c = caller();
  assert.deepEqual(await s.chatAct(c, { kind: "tap", x: 210, y: 456 }), {
    ok: true,
  });
  for (const ws of [a, b])
    assert.deepEqual(marksOf(ws), [
      {
        t: "mark",
        kind: "tap",
        x: 32768,
        y: 32768,
        toX: 32768,
        toY: 32768,
        ms: 0,
      },
    ]);
  assert.deepEqual(
    await s.chatAct(c, {
      kind: "swipe",
      x: 210,
      y: 800,
      toX: 210,
      toY: 100,
      durationMs: 300,
    }),
    { ok: true }
  );
  const sw = marksOf(a)[1];
  assert.equal(sw.kind, "swipe");
  assert.ok(sw.y > sw.toY, "from the bottom up");
  assert.equal(sw.ms, 300);
  // typing and a button ring nothing
  await s.chatAct(c, { kind: "type", text: "hi" });
  await s.chatAct(c, { kind: "button", name: "home" });
  // off the screen: refused, nothing rung
  await s.chatAct(c, { kind: "tap", x: 5000, y: 1 });
  assert.equal(marksOf(a).length, 2);
  assert.equal(marksOf(b).length, 2);
  // the owner's own touch rings nothing
  const A = "a".padEnd(16, "x");
  s.onTouch(A, { phase: "down", x: 100, y: 100 });
  s.onTouch(A, { phase: "up", x: 100, y: 100 });
  assert.equal(marksOf(a).length, 2);
  // refused while the owner drives: nothing rung
  const held = await s.chatAct(c, { kind: "tap", x: 5, y: 5 });
  assert.equal("code" in held && held.code, "owner_driving");
  assert.equal(marksOf(a).length, 2);
  s.dispose();
});
