// The /ws/sim contract (lib/sim/protocol.ts): strict parsing both ways, the
// touch message, and the pictures rebuilt byte for byte from what the real
// helper wrote on a Mac (fixtures/sim-helper/session-27B52.bin).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as W from "../../lib/sim/wire";
import * as P from "../../lib/sim/protocol";

const session = new W.FrameReader(W.SIM_MAX_OUT_BODY).push(
  new Uint8Array(
    fs.readFileSync(
      path.join(__dirname, "fixtures", "sim-helper", "session-27B52.bin")
    )
  )
);

const hello = {
  t: "hello",
  v: 1,
  viewer: "abcdefghijklmnop",
  codecs: ["h264", "jpeg"],
  h264Max: 0,
  screen: { w: 390, h: 844, dpr: 3 },
  client: "phone",
  pref: "auto",
  net: "wifi",
  visible: true,
};
const j = (o: unknown) => JSON.stringify(o);

test("every valid viewer message parses", () => {
  assert.deepEqual(P.parseViewerMsg(j(hello)), hello);
  assert.deepEqual(
    P.parseViewerMsg(j({ ...hello, codecs: ["jpeg"], h264Max: 1368 }))?.t,
    "hello"
  );
  const ok = [
    { t: "ack", s: "v", seq: 1, decodeMs: 3.5 },
    { t: "ack", s: "j", seq: 0xffffffff, decodeMs: 0 },
    { t: "sync" },
    { t: "retry" },
    { t: "pref", pref: "saver" },
    { t: "visible", visible: false, focused: false },
    { t: "key", usage: 4, action: "press", mods: 9 },
    { t: "key", usage: 231, action: "down", mods: 0 },
    { t: "text", text: "Hello, world!" },
    { t: "button", name: "home" },
    { t: "ping", at: 123 },
  ];
  for (const m of ok) assert.deepEqual(P.parseViewerMsg(j(m)), m, j(m));
});

test("viewer messages out of range or out of shape are refused", () => {
  const bad: unknown[] = [
    null,
    [],
    "hello",
    { t: "nope" },
    { ...hello, v: 2 },
    { ...hello, viewer: "short" },
    { ...hello, viewer: "has spaces in it!!" },
    { ...hello, codecs: [] },
    { ...hello, codecs: ["vp9"] },
    { ...hello, codecs: ["h264", "h264"] },
    { ...hello, h264Max: 100 },
    { ...hello, h264Max: 5000 },
    { ...hello, screen: { w: 0, h: 1, dpr: 1 } },
    { ...hello, screen: { w: 1, h: 1, dpr: 9 } },
    { ...hello, client: "watch" },
    { ...hello, pref: "best" },
    { ...hello, net: "5g" },
    { ...hello, visible: "yes" },
    { ...hello, extra: 1 },
    { t: "ack", s: "v", seq: 0, decodeMs: 1 },
    { t: "ack", s: "v", seq: 1.5, decodeMs: 1 },
    { t: "ack", s: "v", seq: 2 ** 32, decodeMs: 1 },
    { t: "ack", s: "x", seq: 1, decodeMs: 1 },
    { t: "ack", s: "v", seq: 1, decodeMs: 10001 },
    { t: "ack", s: "v", seq: 1, decodeMs: -1 },
    { t: "key", usage: 3, action: "press", mods: 0 },
    { t: "key", usage: 232, action: "press", mods: 0 },
    { t: "key", usage: 4, action: "tap", mods: 0 },
    { t: "key", usage: 4, action: "press", mods: 16 },
    { t: "key", usage: 4, action: "down", mods: 1 },
    { t: "text", text: "" },
    { t: "text", text: "a".repeat(101) },
    { t: "text", text: "café" },
    { t: "text", text: "a\u0000b" },
    { t: "button", name: "siri" },
    { t: "pref", pref: "auto", more: 1 },
    { t: "ping", at: "now" },
  ];
  for (const m of bad) assert.equal(P.parseViewerMsg(j(m)), null, j(m));
  assert.equal(P.parseViewerMsg("{not json"), null);
  assert.equal(P.parseViewerMsg(j({ t: "ping", at: NaN })), null);
  // Too long, even when well formed
  const long = j({ t: "text", text: "a".repeat(100) }) + " ".repeat(2049);
  assert.equal(P.parseViewerMsg(long), null);
  assert.ok(P.parseViewerMsg(j({ t: "text", text: "a".repeat(100) })));
});

test("a button the device lacks is refused", () => {
  const m = j({ t: "button", name: "lock" });
  assert.equal(P.parseViewerMsg(m, { buttons: ["home"] }), null);
  assert.deepEqual(P.parseViewerMsg(m, { buttons: ["home", "lock"] }), {
    t: "button",
    name: "lock",
  });
});

test("the touch message is exactly wire's TOUCH from its type byte on", () => {
  for (const phase of ["down", "move", "up"] as const) {
    const ours = P.encodeViewerTouch(phase, 100, 65535);
    const theirs = W.viewerBody(
      W.parseViewerBinary(W.encodeTouch(0, phase, 100, 65535).slice(4), 8)!
    );
    assert.deepEqual(ours, theirs);
    assert.deepEqual(P.parseTouch(ours), { phase, x: 100, y: 65535 });
  }
  const good = P.encodeViewerTouch("down", 1, 2);
  const bad = (edit: (b: Uint8Array) => void) => {
    const b = good.slice();
    edit(b);
    return P.parseTouch(b);
  };
  assert.equal(
    bad((b) => (b[0] = 0x11)),
    null,
    "a swipe"
  );
  assert.equal(
    bad((b) => (b[1] = 1)),
    null,
    "flags"
  );
  assert.equal(
    bad((b) => (b[2] = 1)),
    null,
    "reserved"
  );
  assert.equal(
    bad((b) => (b[4] = 1)),
    null,
    "an id"
  );
  assert.equal(
    bad((b) => (b[8] = 4)),
    null,
    "a phase"
  );
  assert.equal(
    bad((b) => (b[9] = 1)),
    null,
    "a second finger"
  );
  assert.equal(
    bad((b) => (b[15] = 1)),
    null,
    "reserved body"
  );
  assert.equal(P.parseTouch(good.subarray(0, 15)), null);
  assert.equal(P.parseTouch(new Uint8Array(17)), null);
  assert.equal(P.parseTouch(new Uint8Array(4096)), null);
});

test("pictures rebuilt from decoded frames are the helper's bytes", () => {
  let videos = 0;
  let configs = 0;
  for (const f of session) {
    if (f.type === W.SIM_T_H264 || f.type === W.SIM_T_JPEG) {
      const v = W.decodeVideo(f)!;
      const ours = P.viewerVideo(v);
      assert.deepEqual(ours, W.viewerBody(f));
      const back = W.decodeVideo(W.parseViewerBinary(ours)!)!;
      assert.deepEqual(back, v);
      videos++;
    }
    if (f.type === W.SIM_T_VIDEO_CONFIG) {
      const c = W.parseVideoConfig(W.decodeJson(f))!;
      const ours = W.parseViewerBinary(P.viewerVideoConfig(c))!;
      assert.equal(ours.type, W.SIM_T_VIDEO_CONFIG);
      assert.deepEqual(W.parseVideoConfig(W.decodeJson(ours)), c);
      configs++;
    }
  }
  assert.equal(videos, 5);
  assert.equal(configs, 2);
});

const state = {
  t: "state",
  v: 1,
  device: {
    udid: "A27E077A-EB5C-4588-99A7-0567DA63FCEB",
    name: "iPhone 17 Pro",
    runtime: "iOS 27.1",
  },
  machine: "Mac Studio",
  mode: "live",
  live: true,
  driver: {
    kind: "none",
    you: false,
    label: "No one is driving",
    hint: "Touch the picture to drive",
  },
  viewers: 1,
  quality: {
    step: 5,
    label: "Sharp",
    fps: 42,
    latencyMs: 38,
    mode: "h264",
    pref: "auto",
    slow: false,
  },
  input: { touch: true, keys: true, text: true, buttons: ["home"] },
  notice: null,
};

test("the page takes the machine's messages, cut to size", () => {
  assert.deepEqual(P.parseServerMsg(j(state)), state);
  const long = P.parseServerMsg(
    j({
      ...state,
      machine: "M".repeat(500),
      notice: { code: "busy", text: "x".repeat(5000) },
    })
  );
  // Too long as a whole: refused
  assert.equal(long, null);
  const cut = P.parseServerMsg(j({ ...state, machine: "M".repeat(500) }));
  assert.equal(cut?.t === "state" && cut.machine.length, 120);
  assert.deepEqual(P.parseServerMsg(j({ t: "pong", at: 5 })), {
    t: "pong",
    at: 5,
  });
  assert.deepEqual(
    P.parseServerMsg(j({ t: "ended", reason: "stopped", text: "x" })),
    {
      t: "ended",
      reason: "stopped",
      text: "x",
    }
  );
  for (const bad of [
    { ...state, mode: "dancing" },
    { ...state, device: { ...state.device, udid: "nope" } },
    { ...state, driver: { ...state.driver, kind: "robot" } },
    { ...state, quality: { ...state.quality, step: 9 } },
    { ...state, notice: { code: "<b>", text: "x" } },
    { ...state, v: 2 },
    { t: "ended", reason: "bored", text: "x" },
    { t: "error", code: "x", text: "x" },
    { t: "html", html: "<script>" },
  ])
    assert.equal(P.parseServerMsg(j(bad)), null, j(bad));
  // Unknown buttons are dropped, not trusted
  const b = P.parseServerMsg(
    j({
      ...state,
      input: { ...state.input, buttons: ["home", "siri", "home"] },
    })
  );
  assert.deepEqual(b?.t === "state" && b.input.buttons, ["home"]);
});

test("the screen's turn comes along when the Mac knows it, 0 to 3 only", () => {
  for (const turn of [0, 1, 2, 3])
    assert.deepEqual(P.parseServerMsg(j({ ...state, turn })), {
      ...state,
      turn,
    });
  // Absent, or anything else: as if it weren't there, the rest still read
  for (const turn of [undefined, 4, -1, 1.5, "1", null, true]) {
    const m = P.parseServerMsg(j({ ...state, turn }));
    assert.deepEqual(m, state, String(turn));
    assert.ok(m && !("turn" in m), String(turn));
  }
});

test("the quality line and the place words", () => {
  assert.equal(
    P.qualityText({ label: "Sharp", fps: 42, latencyMs: 38 }),
    "Sharp · 42 fps · 38 ms"
  );
  assert.equal(
    P.SIM_TEXT.stoppedBy("iPhone 17 Pro", "phone"),
    "iPhone 17 Pro was stopped on your phone."
  );
  assert.equal(
    P.SIM_TEXT.stoppedBy("iPhone 17 Pro", "mac"),
    "iPhone 17 Pro was stopped in the Mac app."
  );
  assert.equal(
    P.SIM_TEXT.mostRunning("Mac Studio", 2),
    "Mac Studio is already running 2 simulators. Stop one first, or allow more in Settings, Machines, Mac Studio."
  );
  for (const v of Object.values(P.SIM_TEXT)) {
    const s =
      typeof v === "string"
        ? v
        : (v as (...a: unknown[]) => string)("A", "B", 2);
    assert.ok(!s.includes("—"), s);
  }
});
