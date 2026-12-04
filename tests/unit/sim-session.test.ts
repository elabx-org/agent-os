// One live simulator and its viewers (lib/sim/session.ts), driven with the
// fake helper's stream mode: the helper's life, the ack window end to end,
// hidden viewers, keep-alive, the restart table, typing and the usage log.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn as nodeSpawn } from "node:child_process";
import path from "node:path";
import * as W from "../../lib/sim/wire";
import { SimHelper } from "../../lib/sim/helper";
import {
  SimSession,
  type SessionDeps,
  type ViewerSocket,
} from "../../lib/sim/session";
import { FAKE_BUILD } from "../../lib/sim/sessions";
import { StillLimiter } from "../../lib/sim/stills";
import {
  parseServerMsg,
  type ServerMsg,
  type SimStateMsg,
  type ViewerHello,
} from "../../lib/sim/protocol";
import type { HelperBuild } from "../../lib/sim/build";
import type { SimDisplay } from "../../lib/sim/displays";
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
  pictures: W.WireFrame[] = [];
  closed: number | null = null;
  send(data: string | Uint8Array) {
    if (typeof data === "string") {
      const m = parseServerMsg(data);
      assert.ok(m, `the page can read ${data.slice(0, 200)}`);
      this.texts.push(m!);
    } else {
      const f = W.parseViewerBinary(data);
      assert.ok(f);
      this.pictures.push(f!);
    }
  }
  close(code?: number) {
    this.closed = code ?? 1000;
  }
  get state(): SimStateMsg | undefined {
    return [...this.texts]
      .reverse()
      .find((t): t is SimStateMsg => t.t === "state");
  }
  videos(type = W.SIM_T_H264) {
    return this.pictures
      .filter((f) => f.type === type)
      .map((f) => W.decodeVideo(f)!);
  }
}

function hello(id: string, o: Partial<ViewerHello> = {}): ViewerHello {
  return {
    t: "hello",
    v: 1,
    viewer: id.padEnd(16, "x"),
    codecs: ["h264", "jpeg"],
    h264Max: 0,
    screen: { w: 390, h: 844, dpr: 3 },
    client: "desktop",
    pref: "auto",
    net: "wifi",
    visible: true,
    ...o,
  };
}

function makeSession(
  o: {
    mode?: string[];
    build?: HelperBuild;
    started?: boolean;
    keepMinutes?: 0 | 2 | 10 | 30;
    still?: Uint8Array | null;
    udid?: string;
    displays?: () => Promise<SimDisplay[] | null>;
    orient?: SessionDeps["orient"];
  } = {}
) {
  const helpers: SimHelper[] = [];
  /** The screen each helper was started on */
  const screens: (number | undefined)[] = [];
  const usage: UsageLine[] = [];
  const events: string[] = [];
  let started = o.started ?? false;
  const clock = { shift: 0 };
  const deps: SessionDeps = {
    now: () => Date.now() + clock.shift,
    macName: () => "Mac Studio",
    ensureHelper: async () => o.build ?? FAKE_BUILD,
    startHelper: async (s) => {
      screens.push(s.screen);
      const h = await SimHelper.start({
        ...s,
        spawn: ((_b: string, args: string[], opts: object) =>
          nodeSpawn(
            process.execPath,
            [FAKE, ...(o.mode ?? ["stream"]), ...args],
            {
              ...opts,
              cwd: path.dirname(FAKE),
            }
          )) as never,
        startTimeoutMs: 3000,
      });
      helpers.push(h);
      return h;
    },
    ...(o.displays ? { displays: o.displays } : {}),
    ...(o.orient ? { orient: o.orient } : {}),
    listDevices: async () => [],
    screenshot: async () => o.still ?? null,
    shutdown: async (u) => {
      events.push(`shutdown ${u}`);
    },
    settings: () => ({ keepMinutes: o.keepMinutes ?? 10, most: 2 }),
    startedByAgentOS: () => started,
    forgetStarted: () => {
      started = false;
      events.push("forget");
    },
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
      displaysMs: 100,
    },
  };
  const s = new SimSession(
    o.udid ?? UDID,
    { name: "iPhone 17 Pro", runtime: "iOS 27.1" },
    deps
  );
  return { s, helpers, usage, events, clock, screens };
}

const ackAll = (s: SimSession, ws: FakeWs, id: string, from = 0) => {
  for (const v of ws.videos().filter((v) => v.seq > from))
    s.onMessage(id.padEnd(16, "x"), {
      t: "ack",
      s: "v",
      seq: v.seq,
      decodeMs: 1,
    });
};

test("the first viewer starts the helper; it is live; the window holds without acks", async () => {
  const { s, helpers } = makeSession();
  const ws = new FakeWs();
  s.addViewer(ws, hello("a"), "local");
  await until(() => ws.videos().length > 0, "a picture");
  assert.equal(helpers.length, 1);
  assert.equal(
    ws.pictures[0].type,
    W.SIM_T_VIDEO_CONFIG,
    "the config comes first"
  );
  assert.equal(ws.videos()[0].key, true, "then a key frame");
  await sleep(400);
  // No acks: never more than the window (3 at Good)
  assert.ok(ws.videos().length <= 3, `got ${ws.videos().length}`);
  const st = ws.state!;
  assert.equal(st.mode, "live");
  assert.equal(st.live, true);
  assert.equal(st.machine, "Mac Studio");
  assert.equal(st.driver.label, "No one is driving");
  // Acks move it along
  let acked = 0;
  for (let i = 0; i < 20; i++) {
    const n = ws.videos().length;
    ackAll(s, ws, "a", acked);
    acked = ws.videos()[n - 1].seq;
    await sleep(30);
  }
  assert.ok(
    ws.videos().length > 10,
    `pictures flow with acks: ${ws.videos().length}`
  );
  const seqs = ws.videos().map((v) => v.seq);
  assert.deepEqual(
    seqs,
    [...seqs].sort((a, b) => a - b),
    "never an old picture"
  );
  s.removeViewer("a".padEnd(16, "x"));
  await until(
    () => helpers[0].exited !== null,
    "the helper stops after the last viewer",
    3000
  );
  s.dispose();
});

test("a hidden viewer gets nothing; the helper stops after the wait, not before", async () => {
  const { s, helpers } = makeSession();
  const ws = new FakeWs();
  const id = "b".padEnd(16, "x");
  s.addViewer(ws, hello("b"), "link");
  await until(() => ws.videos().length > 0, "a picture");
  s.onMessage(id, { t: "visible", visible: false, focused: false });
  ackAll(s, ws, "b");
  const n = ws.videos().length;
  await sleep(150);
  assert.equal(ws.videos().length, n, "nothing while hidden");
  assert.equal(helpers[0].exited, null, "still running inside the wait");
  assert.equal(ws.state?.live, false);
  // Back before the wait ends: a fresh key frame, same helper
  s.onMessage(id, { t: "visible", visible: true, focused: true });
  await until(() => ws.videos().length > n, "a picture again");
  assert.equal(ws.videos()[n].key, true);
  assert.equal(helpers.length, 1);
  s.onMessage(id, { t: "visible", visible: false, focused: false });
  await until(() => helpers[0].exited !== null, "stopped after the wait", 3000);
  s.dispose();
});

test("a second viewer of the owner sees who drives; touch reaches the helper", async () => {
  const { s, helpers } = makeSession();
  const a = new FakeWs();
  const b = new FakeWs();
  const A = "a".padEnd(16, "x");
  const B = "p".padEnd(16, "x");
  s.addViewer(a, hello("a"), "local");
  s.addViewer(b, hello("p", { client: "phone" }), "link");
  await until(() => helpers.length === 1 && a.videos().length > 0, "live");
  s.onTouch(B, { phase: "down", x: 100, y: 200 });
  s.onTouch(B, { phase: "up", x: 100, y: 200 });
  await until(
    () => a.state?.driver.label === "You are driving on your phone",
    "the bar on the other device"
  );
  assert.equal(b.state?.driver.label, "You are driving");
  assert.equal(a.state?.driver.hint, "Touch the picture to drive here");
  await until(
    () => helpers[0].stderrTail.includes("in touch 3 100 200"),
    "the touch reached the helper"
  );
  // A touch from the desktop takes over
  s.onTouch(A, { phase: "down", x: 1, y: 1 });
  await until(
    () => b.state?.driver.label === "You are driving in another window",
    "driving moved"
  );
  s.onTouch(A, { phase: "up", x: 1, y: 1 });
  s.dispose();
});

test("a viewer that closes mid-gesture lifts its finger where it was", async () => {
  const { s, helpers } = makeSession();
  const a = new FakeWs();
  const A = "a".padEnd(16, "x");
  s.addViewer(a, hello("a"), "local");
  await until(() => helpers.length === 1 && a.videos().length > 0, "live");
  s.onTouch(A, { phase: "down", x: 500, y: 600 });
  s.onTouch(A, { phase: "move", x: 700, y: 800 });
  s.removeViewer(A);
  await until(
    () => helpers[0].stderrTail.includes("in touch 3 700 800"),
    "the finger comes up"
  );
  s.dispose();
});

test("typing is serial; past 8 pieces the owner is told to wait; the log keeps no text", async () => {
  const { s, helpers, usage } = makeSession();
  const a = new FakeWs();
  const A = "a".padEnd(16, "x");
  s.addViewer(a, hello("a"), "local");
  await until(() => helpers.length === 1, "live");
  await until(() => a.state?.input.text === true, "text input on");
  for (let i = 0; i < 12; i++)
    s.onMessage(A, { t: "text", text: "secret".repeat(10) });
  await until(
    () => a.state?.notice?.code === "typing_full",
    "the typing notice"
  );
  assert.equal(a.state?.notice?.text, "Typing is catching up. Wait a moment.");
  await until(
    () => (helpers[0].stderrTail.match(/in text 60/g) ?? []).length >= 9,
    "the pieces typed",
    5000
  );
  await sleep(300);
  const typed = (helpers[0].stderrTail.match(/in text 60/g) ?? []).length;
  assert.equal(typed, 9, "the first and 8 queued; the rest dropped");
  s.removeViewer(A);
  assert.ok(!JSON.stringify(usage).includes("secret"));
  const type = usage.find((l) => l.kind === "type");
  assert.equal(type?.chars, 540);
  assert.ok(usage.find((l) => l.kind === "watch" && l.seconds !== undefined));
  s.dispose();
});

test("busy: the owner is told which process holds it, with still pictures", async () => {
  const jpeg = new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 20, 0, 10, 3, 1, 0, 0, 2, 0, 0, 3, 0,
    0, 0xff, 0xd9,
  ]);
  const { s } = makeSession({ mode: ["busy"], still: jpeg });
  const a = new FakeWs();
  s.addViewer(a, hello("a"), "local");
  await until(() => a.state?.notice?.code === "busy", "busy");
  assert.match(
    a.state!.notice!.text,
    /^Something else on Mac Studio is using this simulator/
  );
  await until(() => a.videos(W.SIM_T_JPEG).length > 0, "a still");
  assert.equal(a.state?.mode, "stills");
  assert.equal(a.state?.input.touch, false);
  s.dispose();
});

test("an Xcode the helper doesn't support: stills and look only", async () => {
  const jpeg = new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 20, 0, 10, 3, 1, 0, 0, 2, 0, 0, 3, 0,
    0, 0xff, 0xd9,
  ]);
  const { s } = makeSession({
    build: {
      state: "unsupported",
      text: "x",
      missing: ["SimDeviceIO"],
      xcode: {
        developerDir: "/x/Contents/Developer",
        version: "28.0",
        build: "28A1",
      },
    },
    still: jpeg,
  });
  const a = new FakeWs();
  const A = "a".padEnd(16, "x");
  s.addViewer(a, hello("a"), "local");
  await until(() => a.state?.notice?.code === "look_only", "look only");
  assert.equal(
    a.state?.notice?.text,
    "Live picture isn't available with Xcode 28.0 yet. Showing a still every 2 seconds."
  );
  await until(() => a.videos(W.SIM_T_JPEG).length > 0, "a still");
  assert.equal(a.state?.quality?.label, "Stills");
  assert.equal(a.state?.input.touch, false);
  // one still in flight at a time
  await sleep(300);
  assert.equal(a.videos(W.SIM_T_JPEG).length, 1);
  s.onMessage(A, { t: "ack", s: "j", seq: 1, decodeMs: 1 });
  await until(() => a.videos(W.SIM_T_JPEG).length > 1, "the next still");
  s.dispose();
});

test("a crashing helper is restarted (the restart table in sim-restart says when it gives up)", async () => {
  const jpeg = new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 20, 0, 10, 3, 1, 0, 0, 2, 0, 0, 3, 0,
    0, 0xff, 0xd9,
  ]);
  // the recorded HELLO names this device
  const { s, helpers } = makeSession({
    mode: ["crash"],
    still: jpeg,
    udid: "A27E077A-EB5C-4588-99A7-0567DA63FCEB",
  });
  const a = new FakeWs();
  s.addViewer(a, hello("a"), "local");
  // crash dies on the first request; restarts after 1, 2 s ...
  await until(() => helpers.length >= 2, "restarted once", 4000);
  assert.equal(a.state?.mode === "starting" || a.state?.mode === "live", true);
  s.dispose();
});

test("keep-alive: a simulator AgentOS started shuts down after the last viewer, others never", async () => {
  for (const started of [true, false]) {
    const { s, events } = makeSession({ started, keepMinutes: 2 });
    const a = new FakeWs();
    s.addViewer(a, hello("a"), "local");
    await until(() => a.videos().length > 0, "live");
    s.removeViewer("a".padEnd(16, "x"));
    await sleep(700);
    if (started)
      assert.deepEqual(
        events.filter((e) => !e.startsWith("idle")),
        [`shutdown ${UDID}`, "forget"]
      );
    else assert.ok(!events.some((e) => e.startsWith("shutdown")));
    assert.ok(
      events.some((e) => e.startsWith("idle")),
      "the registry may forget it"
    );
    s.dispose();
  }
});

test("a viewer that stops acking is closed after 10 s as stalled", async () => {
  const { s, clock } = makeSession();
  const a = new FakeWs();
  s.addViewer(a, hello("a"), "local");
  await until(() => a.videos().length > 0, "live");
  clock.shift = 11_000;
  await until(() => a.closed !== null, "closed", 2000);
  assert.equal(a.closed, 4408);
  assert.equal(a.texts.at(-1)?.t, "error");
  s.dispose();
});

test("the end: every viewer hears why and the helper stops", async () => {
  const { s, helpers } = makeSession();
  const a = new FakeWs();
  const b = new FakeWs();
  s.addViewer(a, hello("a"), "local");
  s.addViewer(b, hello("b", { client: "phone" }), "link");
  await until(() => helpers.length === 1 && a.videos().length > 0, "live");
  s.end(
    "off",
    () => "The simulator was turned off on Unraid.",
    (v) => v.via === "link"
  );
  assert.equal(b.closed, 4410);
  assert.deepEqual(b.texts.at(-1), {
    t: "ended",
    reason: "off",
    text: "The simulator was turned off on Unraid.",
  });
  assert.equal(a.closed, null, "a page on the Mac itself stays");
  s.end("stopped", (v) => SimSession.stoppedText("iPhone 17 Pro", "phone"));
  assert.equal(a.closed, 4410);
  assert.equal(
    (a.texts.at(-1) as { text: string }).text,
    "iPhone 17 Pro was stopped on your phone."
  );
  await until(() => helpers[0].exited !== null, "the helper stops");
  s.dispose();
});

test("a simulator shut down outside AgentOS is no longer counted as one it started", async () => {
  for (const how of ["device_gone", "two readings"] as const) {
    const { s, helpers, events } = makeSession({ started: true });
    const a = new FakeWs();
    s.addViewer(a, hello("a"), "local");
    await until(() => helpers.length === 1 && a.videos().length > 0, "live");
    const h = helpers[0] as unknown as {
      emit(name: string, v: unknown): void;
    };
    if (how === "device_gone") {
      h.emit("exit", {
        code: 4,
        signal: null,
        kind: "device_gone",
        stderrTail: "",
      });
    } else {
      h.emit("event", { event: "device", state: "Shutdown" });
      h.emit("event", { event: "device", state: "Shutdown" });
    }
    assert.equal(a.closed, 4410, how);
    assert.ok(events.includes("forget"), `${how}: forgotten`);
    assert.ok(
      !events.some((e) => e.startsWith("shutdown")),
      `${how}: AgentOS shuts nothing down itself`
    );
    s.dispose();
    // the exit above was made up: the fake helper itself still runs
    await helpers[0].stop();
  }
});

test("a key held down comes up when its viewer leaves or another device drives", async () => {
  for (const how of ["leaves", "takes over"] as const) {
    const { s, helpers } = makeSession();
    const a = new FakeWs();
    const b = new FakeWs();
    const A = "a".padEnd(16, "x");
    const B = "b".padEnd(16, "x");
    s.addViewer(a, hello("a"), "local");
    s.addViewer(b, hello("b", { client: "phone" }), "link");
    await until(() => helpers.length === 1 && a.videos().length > 0, "live");
    const calls: string[] = [];
    const h = helpers[0];
    const key = h.key.bind(h);
    h.key = (usage, action, mods) => {
      calls.push(`${usage} ${action}`);
      return key(usage, action, mods);
    };
    s.onMessage(A, { t: "key", usage: 225, action: "down", mods: 0 });
    s.onMessage(A, { t: "key", usage: 4, action: "down", mods: 0 });
    s.onMessage(A, { t: "key", usage: 4, action: "up", mods: 0 });
    if (how === "leaves") s.removeViewer(A);
    else s.onTouch(B, { phase: "down", x: 5, y: 5 });
    assert.deepEqual(calls, ["225 down", "4 down", "4 up", "225 up"], how);
    s.dispose();
  }
});

test("the bar never names a window that closed; a reconnect of the same page keeps driving", async () => {
  const { s, helpers } = makeSession();
  const a = new FakeWs();
  const b = new FakeWs();
  const M = "m".padEnd(16, "x");
  s.addViewer(a, hello("m", { client: "mac" }), "local");
  s.addViewer(b, hello("p", { client: "phone" }), "link");
  await until(() => helpers.length === 1 && a.videos().length > 0, "live");
  s.onTouch(M, { phase: "down", x: 1, y: 1 });
  s.onTouch(M, { phase: "up", x: 1, y: 1 });
  assert.equal(b.state?.driver.label, "You are driving in the Mac app");
  // the same page again on a new socket: still driving
  const a2 = new FakeWs();
  s.addViewer(a2, hello("m", { client: "mac" }), "local");
  assert.equal(a2.state?.driver.label, "You are driving");
  assert.equal(b.state?.driver.label, "You are driving in the Mac app");
  // the Mac app closes
  s.removeViewer(M);
  assert.equal(b.state?.driver.label, "No one is driving");
  assert.equal(b.state?.driver.hint, "Touch the picture to drive");
  s.dispose();
});

test("a key or button sent after typed text waits behind it on the Mac", async () => {
  const { s, helpers } = makeSession();
  const a = new FakeWs();
  const A = "a".padEnd(16, "x");
  s.addViewer(a, hello("a"), "local");
  await until(() => a.state?.input.text === true, "text input on");
  const order: string[] = [];
  const h = helpers[0];
  const text = h.text.bind(h);
  const key = h.key.bind(h);
  const button = h.button.bind(h);
  h.text = (t) => {
    order.push(`text ${t.length}`);
    return text(t);
  };
  h.key = (u, act, m) => {
    order.push(`key ${u}`);
    return key(u, act, m);
  };
  h.button = (n, ...rest) => {
    order.push(`button ${n}`);
    return button(n, ...rest);
  };
  // a long paste in pieces, then Return, then Home
  for (let i = 0; i < 3; i++)
    s.onMessage(A, { t: "text", text: "x".repeat(100) });
  s.onMessage(A, { t: "key", usage: 40, action: "press", mods: 0 });
  s.onMessage(A, { t: "button", name: "home" });
  await until(() => order.length === 5, "all sent", 5000);
  assert.deepEqual(order, [
    "text 100",
    "text 100",
    "text 100",
    "key 40",
    "button home",
  ]);
  // with nothing typing, a key goes at once
  await sleep(100);
  s.onMessage(A, { t: "key", usage: 4, action: "press", mods: 0 });
  assert.equal(order.at(-1), "key 4");
  s.dispose();
});

test("a key waiting behind typed text is never pressed once its viewer has left", async () => {
  const { s, helpers } = makeSession();
  const a = new FakeWs();
  const b = new FakeWs();
  const A = "a".padEnd(16, "x");
  s.addViewer(a, hello("a"), "local");
  s.addViewer(b, hello("b", { client: "phone" }), "link");
  await until(() => a.state?.input.text === true, "text input on");
  const calls: string[] = [];
  const h = helpers[0];
  const text = h.text.bind(h);
  const key = h.key.bind(h);
  h.text = (t) => {
    calls.push(`text ${t.length}`);
    return text(t);
  };
  h.key = (u, act, m) => {
    calls.push(`key ${u} ${act}`);
    return key(u, act, m);
  };
  // text on its way, Control down behind it, and the page closes at once
  s.onMessage(A, { t: "text", text: "x".repeat(100) });
  s.onMessage(A, { t: "key", usage: 224, action: "down", mods: 0 });
  s.removeViewer(A);
  await sleep(1500);
  assert.deepEqual(calls, ["text 100"]);
  s.dispose();
});

test("an iPhone Duo: the helper follows the lit screen, and its turn reaches the page", async () => {
  const screen = (id: number, active: boolean, turn: 0 | 1 = 0) => ({
    id,
    active,
    primary: id === 1,
    turn,
    width: 100,
    height: 200,
  });
  let open = false;
  let calls = 0;
  const { s, helpers, screens } = makeSession({
    displays: async () => {
      calls++;
      return [screen(1, !open), screen(3, open, 1)];
    },
  });
  const a = new FakeWs();
  s.addViewer(a, hello("a"), "local");
  await until(() => a.videos().length > 0, "a picture");
  assert.deepEqual(screens, [1], "closed: the outer screen");
  assert.equal(a.state?.turn, 0);
  // Unfolded: a new helper on the inner screen, on the same socket
  open = true;
  await until(() => helpers.length === 2, "a helper on the inner screen");
  await until(
    () => a.state?.mode === "live" && a.state?.turn === 1,
    "live again, turned"
  );
  // A fresh config, then a key picture from the new helper
  const configAt = () =>
    a.pictures.flatMap((f, i) => (f.type === W.SIM_T_VIDEO_CONFIG ? [i] : []));
  await until(
    () =>
      configAt().length >= 2 &&
      a.pictures.slice(configAt()[1]).some((f) => f.type === W.SIM_T_H264),
    "pictures again"
  );
  const next = a.pictures
    .slice(configAt()[1])
    .find((f) => f.type === W.SIM_T_H264)!;
  assert.equal(W.decodeVideo(next)!.key, true);
  assert.deepEqual(screens, [1, 3]);
  assert.equal(a.closed, null, "the socket stays open");
  assert.equal(helpers[0].exited?.kind, "normal");
  // The same screen: no restart
  await sleep(400);
  assert.equal(helpers.length, 2);
  // Nobody watching: no more checks
  s.removeViewer(hello("a").viewer);
  const n = calls;
  await sleep(400);
  assert.equal(calls, n);
  s.dispose();
});

test("devicectl failing changes nothing: the helper picks as before", async () => {
  const { s, helpers, screens } = makeSession({ displays: async () => null });
  const a = new FakeWs();
  s.addViewer(a, hello("a"), "local");
  await until(() => a.videos().length > 0, "a picture");
  await sleep(400);
  assert.deepEqual(screens, [undefined]);
  assert.equal(helpers.length, 1);
  assert.ok(a.state && !("turn" in a.state));
  s.dispose();
});

test("pose buttons only reach the page for a device with two screens", async () => {
  const screen = (id: number, active: boolean) => ({
    id,
    active,
    primary: id === 1,
    turn: 0 as const,
    width: 100,
    height: 200,
  });
  for (const [list, poses] of [
    [[screen(1, true)], false],
    [[screen(1, true), screen(3, false)], true],
    [null, true],
  ] as const) {
    const { s } = makeSession({
      mode: ["stream", "pose"],
      displays: async () => (list ? [...list] : null),
    });
    const a = new FakeWs();
    s.addViewer(a, hello("a"), "local");
    await until(() => a.state?.input.touch === true, "live input");
    const got = a.state!.input.buttons;
    assert.equal(
      got.includes("pose-book"),
      poses,
      `${list ? list.length : "unknown"} screens`
    );
    assert.equal(s.buttons().includes("pose-closed"), poses);
    // Rotate still works out from the lit screen on any device
    assert.ok(got.includes("rotate-left") && got.includes("rotate-right"));
    s.dispose();
  }
});

test("owner's rotate on a helper with no turn buttons goes through devicectl; a failure flashes once and the buttons go", async () => {
  const sent: string[] = [];
  let works = true;
  let turn: 0 | 1 | 3 = 0;
  const { s, helpers } = makeSession({
    mode: ["stream"],
    displays: async () => [
      { id: 1, active: true, primary: true, turn, width: 100, height: 200 },
    ],
    orient: async (udid, held) => {
      assert.equal(udid, UDID);
      sent.push(held);
      if (works)
        turn = held === "turn-right" ? 1 : held === "turn-left" ? 3 : 0;
      return works;
    },
  });
  const a = new FakeWs();
  s.addViewer(a, hello("a"), "local");
  await until(() => a.state?.input.touch === true, "live input");
  const A = hello("a").viewer;
  assert.ok(a.state!.input.buttons.includes("rotate-left"));
  assert.ok(s.buttons().includes("rotate-right"));
  s.onMessage(A, { t: "button", name: "rotate-right" });
  await until(() => sent.length === 1, "devicectl called");
  assert.deepEqual(sent, ["turn-right"]);
  assert.ok(!helpers[0].stderrTail.includes("in button"), "no helper button");
  works = false;
  // Its screen check picks up the turn; left from there is upright
  await until(() => a.state?.turn === 1, "turned right");
  s.onMessage(A, { t: "button", name: "rotate-left" });
  await until(
    () => !a.state!.input.buttons.includes("rotate-left"),
    "rotate buttons gone"
  );
  assert.deepEqual(sent, ["turn-right", "turn-portrait"]);
  assert.ok(
    a.texts.some((t) => t.t === "state" && t.notice?.code === "input_failed"),
    "the owner is told"
  );
  // Never tried again
  s.onMessage(A, { t: "button", name: "rotate-left" });
  await sleep(150);
  assert.equal(sent.length, 2);
  s.dispose();
});

test("no devicectl and no turn buttons: no rotate buttons", async () => {
  for (const o of [
    // devicectl failing for its screens: not offered even when wired in
    { displays: async () => null, orient: async () => true },
    // Not wired in
    {
      displays: async () => [
        {
          id: 1,
          active: true,
          primary: true,
          turn: 0 as const,
          width: 100,
          height: 200,
        },
      ],
    },
  ]) {
    const { s } = makeSession({ mode: ["stream"], ...o });
    const a = new FakeWs();
    s.addViewer(a, hello("a"), "local");
    await until(() => a.state?.input.touch === true, "live input");
    assert.ok(!a.state!.input.buttons.includes("rotate-left"));
    assert.ok(!s.buttons().includes("rotate-right"));
    s.dispose();
  }
});
