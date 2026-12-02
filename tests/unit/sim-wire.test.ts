// The wire protocol, checked against bytes the real helper wrote and read on
// a Mac (tests/unit/fixtures/sim-helper, Xcode 27.2, build 27B52).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as W from "../../lib/sim/wire";
import type { StreamConfig } from "../../lib/sim/types";

const fx = (name: string) =>
  new Uint8Array(
    fs.readFileSync(path.join(__dirname, "fixtures", "sim-helper", name))
  );

function readAll(bytes: Uint8Array, maxBody = W.SIM_MAX_OUT_BODY) {
  const r = new W.FrameReader(maxBody);
  const frames = r.push(bytes);
  assert.equal(r.error, null);
  assert.equal(r.buffered, 0);
  return frames;
}

const session = readAll(fx("session-27B52.bin"));
const sent = readAll(fx("session-27B52.stdin.bin"), W.SIM_MAX_IN_BODY);

test("the recorded session reads as whole frames in the recorded order", () => {
  assert.deepEqual(
    session.map((f) => f.type),
    [
      0x80, 0x82, 0x84, 0x86, 0x84, 0x85, 0x85, 0x85, 0x86, 0x82, 0x82, 0x87,
      0x87, 0x88, 0x83, 0x83, 0x83, 0x82, 0x8a,
    ]
  );
  for (const f of session) assert.equal(f.flags, 0);
});

test("the reader gives the same frames however the bytes are split", () => {
  const bytes = fx("session-27B52.bin");
  for (const size of [1, 3, 7, 512, 4099]) {
    const r = new W.FrameReader(W.SIM_MAX_OUT_BODY);
    const got: W.WireFrame[] = [];
    for (let o = 0; o < bytes.length; o += size)
      got.push(...r.push(bytes.subarray(o, o + size)));
    assert.equal(got.length, session.length, `chunks of ${size}`);
    got.forEach((f, i) => {
      assert.equal(f.type, session[i].type);
      assert.equal(f.id, session[i].id);
      assert.deepEqual(f.body, session[i].body);
    });
  }
});

test("a bad length stops the reader for good", () => {
  for (const len of [0, 7, 8 + W.SIM_MAX_IN_BODY + 1]) {
    const r = new W.FrameReader(W.SIM_MAX_IN_BODY);
    const b = new Uint8Array(16);
    new DataView(b.buffer).setUint32(0, len, true);
    assert.deepEqual(r.push(b), []);
    assert.deepEqual(r.error, { code: "bad_length", len });
    assert.deepEqual(r.push(fx("session-27B52.stdin.bin")), []);
  }
});

test("HELLO from the Mac passes the strict check", () => {
  const h = W.parseHello(W.decodeJson(session[0]));
  assert.ok(h);
  assert.equal(h.proto, 1);
  assert.equal(h.helper, W.SIMHELPER_VERSION);
  assert.deepEqual(h.xcode, { version: "27.2", build: "27B52" });
  assert.equal(h.check, "known");
  assert.equal(h.device?.udid, "A27E077A-EB5C-4588-99A7-0567DA63FCEB");
  assert.deepEqual(h.surface, {
    width: 1260,
    height: 2736,
    format: "BGRA",
    scale: 3,
  });
  assert.deepEqual(h.encoders.h264, ["hardware", "lowlatency", "software"]);
  assert.equal(h.input.touch2, false);
  assert.equal(h.input.rotate, false);
  assert.ok(h.input.buttons.includes("home"));
  assert.equal(h.limits.maxIn, W.SIM_MAX_IN_BODY);
  assert.equal(h.limits.maxOut, W.SIM_MAX_OUT_BODY);
});

test("the strict checks refuse what doesn't fit", () => {
  const hello = W.decodeJson(session[0]) as Record<string, unknown>;
  assert.equal(W.parseHello({ ...hello, proto: "1" }), null);
  assert.equal(W.parseHello({ ...hello, input: null }), null);
  assert.equal(W.parseHello([]), null);
  assert.equal(W.parseHello(null), null);
  assert.equal(W.parseStartFailed({ reason: "busy" }), null);
  assert.equal(W.parseEnded({ reason: "nope", text: "x" }), null);
  assert.equal(W.parseEvent({ event: "warn", code: "nope", text: "x" }), null);
  assert.equal(W.parseVideoConfig({ stream: "h264" }), null);
});

test("VIDEO_CONFIG, H.264 and JPEG frames decode", () => {
  const jpegCfg = W.parseVideoConfig(W.decodeJson(session[2]));
  assert.deepEqual(jpegCfg, {
    stream: "jpeg",
    codec: "jpeg",
    width: 74,
    height: 160,
    surfaceWidth: 1260,
    surfaceHeight: 2736,
    encoder: null,
    hardware: null,
  });
  const h264Cfg = W.parseVideoConfig(W.decodeJson(session[4]));
  assert.ok(h264Cfg);
  assert.equal(h264Cfg.stream, "h264");
  assert.equal(h264Cfg.width, 146);
  assert.equal(h264Cfg.height, 320);
  assert.equal(h264Cfg.hardware, true);
  assert.match(h264Cfg.codec, /^avc1\.[0-9a-f]{6}$/);

  const video = session.filter((f) => f.type === W.SIM_T_H264);
  const frames = video.map((f) => W.decodeVideo(f)!);
  assert.equal(frames.length, 3);
  assert.equal(frames[0].key, true);
  assert.deepEqual(
    frames.map((v) => v.seq),
    [1, 2, 3]
  );
  for (const v of frames) {
    assert.equal(v.stream, "h264");
    assert.equal(v.width, 146);
    assert.equal(v.height, 320);
    assert.ok(v.captureUs > 0);
  }
  // The key frame carries SPS, PPS and an IDR slice, as Annex B.
  const types = W.annexbNalTypes(frames[0].data);
  assert.deepEqual(types.slice(0, 2), [7, 8]);
  assert.ok(types.includes(5));
  const sps = W.annexbNals(frames[0].data)[0];
  assert.equal(W.codecFromSps(sps), h264Cfg.codec);
  for (const v of frames.slice(1))
    assert.ok(!W.annexbNalTypes(v.data).includes(7));

  const jpegs = session
    .filter((f) => f.type === W.SIM_T_JPEG)
    .map((f) => W.decodeVideo(f)!);
  assert.equal(jpegs.length, 2);
  for (const j of jpegs) {
    assert.equal(j.stream, "jpeg");
    assert.equal(j.key, true);
    assert.deepEqual([...j.data.subarray(0, 2)], [0xff, 0xd8]);
  }
});

test("stills, STATUS, ERRORs and ENDED decode", () => {
  const jpeg = W.decodeStill(session[11])!;
  assert.equal(session[11].id, 4);
  assert.equal(jpeg.format, "jpeg");
  assert.equal(jpeg.fellBack, false);
  assert.equal(Math.max(jpeg.width, jpeg.height), 160);
  assert.deepEqual([...jpeg.data.subarray(0, 2)], [0xff, 0xd8]);
  const png = W.decodeStill(session[12])!;
  assert.equal(session[12].id, 5);
  assert.equal(png.format, "png");
  assert.deepEqual([...png.data.subarray(1, 4)], [0x50, 0x4e, 0x47]);

  const status = W.parseStatus(W.decodeJson(session[13]));
  assert.ok(status);
  assert.equal(session[13].id, 6);
  assert.equal(status.bitrate, 300000);
  assert.equal(status.jpegFrames, 3);

  const errs = session
    .filter((f) => f.type === W.SIM_T_ERROR)
    .map((f) => [f.id, W.decodeError(f)]);
  assert.deepEqual(errs, [
    [7, { code: 4, name: "bad_value", aboutType: 0x01, text: "maxFps: 1..60" }],
    [
      8,
      {
        code: 3,
        name: "unknown_type",
        aboutType: 0x7f,
        text: "unknown message type 0x7f",
      },
    ],
    [9, { code: 10, name: "text_unmappable", aboutType: 0x14, text: "at 3" }],
  ]);
  assert.deepEqual(W.parseEnded(W.decodeJson(session[18])), {
    reason: "stdin_closed",
    text: "The parent closed the helper's input.",
  });
});

test("the recorded START_FAILED bodies pass the strict check", () => {
  const [busy] = readAll(fx("start-busy.bin"));
  assert.equal(busy.type, W.SIM_T_START_FAILED);
  assert.deepEqual(W.parseStartFailed(W.decodeJson(busy)), {
    proto: 1,
    reason: "busy",
    missing: [],
    xcode: null,
    text: "Something else on this Mac is using this simulator (process 2671).",
    holderPid: 2671,
  });
  const [unsupported] = readAll(fx("check-unsupported.bin"));
  const s = W.parseStartFailed(W.decodeJson(unsupported))!;
  assert.equal(s.reason, "unsupported");
  assert.deepEqual(s.missing, ["SimulatorKit"]);
  assert.deepEqual(s.xcode, { version: "99.0", build: "99A1" });
});

const RECORDED_CONFIG: StreamConfig = {
  maxLongSide: 320,
  h264: true,
  maxFps: 10,
  bitrate: 300000,
  window: 3,
  encoder: "auto",
  refine: 2,
  forceKey: false,
  keyIntervalS: 0,
  jpeg: true,
  jpegFps: 2,
  jpegLongSide: 160,
  jpegQuality: 30,
  jpegWindow: 1,
};

function bytesOf(f: W.WireFrame): number[] {
  const out = new Uint8Array(W.SIM_HEADER + f.body.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, W.SIM_LEN_MIN + f.body.length, true);
  v.setUint8(4, f.type);
  v.setUint8(5, f.flags);
  v.setUint32(8, f.id, true);
  out.set(f.body, W.SIM_HEADER);
  return [...out];
}

test("the encoders write exactly the bytes the Mac helper accepted", () => {
  const byId = (id: number, type: number) =>
    bytesOf(sent.find((f) => f.id === id && f.type === type)!);
  assert.deepEqual(
    [...W.encodeConfig(1, RECORDED_CONFIG)],
    byId(1, W.SIM_T_CONFIG)
  );
  assert.deepEqual(
    [
      ...W.encodeConfig(3, {
        ...RECORDED_CONFIG,
        h264: false,
        jpeg: false,
        refine: 0,
      }),
    ],
    byId(3, W.SIM_T_CONFIG)
  );
  assert.deepEqual(
    [
      ...W.encodeSwipe(2, {
        x1: 32768,
        y1: 52000,
        x2: 32768,
        y2: 30000,
        durationMs: 400,
        steps: 10,
      }),
    ],
    byId(2, W.SIM_T_SWIPE)
  );
  assert.deepEqual(
    [...W.encodeStill(4, { format: "jpeg", quality: 50, longSide: 160 })],
    byId(4, W.SIM_T_STILL)
  );
  assert.deepEqual(
    [...W.encodeStill(5, { format: "png", longSide: 160 })],
    byId(5, W.SIM_T_STILL)
  );
  assert.deepEqual([...W.encodeStatus(6)], byId(6, W.SIM_T_STATUS));
  assert.deepEqual([...W.encodeText(9, "café")], byId(9, W.SIM_T_TEXT));
  assert.deepEqual([...W.encodeText(10, "Hello 42")], byId(10, W.SIM_T_TEXT));
  const acks = sent.filter((f) => f.type === W.SIM_T_ACK);
  assert.ok(acks.length > 3);
  assert.deepEqual([...W.encodeAck("h264", 1)].length, bytesOf(acks[0]).length);
});

test("the encoders refuse values the helper would refuse", () => {
  const bad: [string, () => unknown][] = [
    ["fps 0", () => W.encodeConfig(1, { ...RECORDED_CONFIG, maxFps: 0 })],
    ["fps 61", () => W.encodeConfig(1, { ...RECORDED_CONFIG, maxFps: 61 })],
    [
      "side 100",
      () => W.encodeConfig(1, { ...RECORDED_CONFIG, maxLongSide: 100 }),
    ],
    ["bitrate", () => W.encodeConfig(1, { ...RECORDED_CONFIG, bitrate: 99 })],
    ["id 0", () => W.encodeStatus(0)],
    ["x", () => W.encodeTouch(0, "down", 70000, 1)],
    ["y", () => W.encodeTouch(0, "down", 1, -1)],
    ["text empty", () => W.encodeText(1, "")],
    ["text long", () => W.encodeText(1, "a".repeat(1001))],
    ["text bytes", () => W.encodeText(1, "€".repeat(1334))],
    ["usage", () => W.encodeHidKey(1, 300)],
    [
      "steps",
      () =>
        W.encodeSwipe(1, {
          x1: 0,
          y1: 0,
          x2: 1,
          y2: 1,
          durationMs: 100,
          steps: 1,
        }),
    ],
  ];
  for (const [name, f] of bad) assert.throws(f, RangeError, name);
});

test("viewer frames carry a frame from its type byte on", () => {
  const f = session[13];
  const v = W.viewerBody(f);
  const back = W.parseViewerBinary(v)!;
  assert.equal(back.type, f.type);
  assert.equal(back.id, f.id);
  assert.deepEqual(back.body, f.body);
  assert.equal(W.parseViewerBinary(new Uint8Array(4)), null);
  const reserved = v.slice();
  reserved[2] = 1;
  assert.equal(W.parseViewerBinary(reserved), null);
});

test("toFraction maps a pixel to the 0..65535 range", () => {
  assert.equal(W.toFraction(0, 100), 0);
  assert.equal(W.toFraction(100, 100), 65535);
  assert.equal(W.toFraction(-5, 100), 0);
  assert.equal(W.toFraction(500, 100), 65535);
  assert.equal(W.toFraction(50, 100), 32768);
});

test("a frame with flags or reserved bytes set stops the reader", () => {
  for (const [at, value] of [
    [5, 0xff],
    [6, 0xef],
    [7, 0xbe],
  ]) {
    const r = new W.FrameReader(W.SIM_MAX_OUT_BODY);
    const ok = new Uint8Array(12);
    new DataView(ok.buffer).setUint32(0, 8, true);
    ok[4] = W.SIM_T_OK;
    const bad = ok.slice();
    bad[at] = value;
    assert.equal(r.push(ok).length, 1);
    assert.deepEqual(r.push(bad), []);
    assert.equal(r.error?.code, "bad_header");
    assert.deepEqual(r.push(ok), [], "nothing after it");
  }
});

test("START_FAILED busy may name the process that holds the device", () => {
  const base = {
    proto: 1,
    reason: "busy",
    missing: [],
    xcode: null,
    text: "Something else on this Mac is using this simulator (process 4321).",
  };
  assert.equal(
    W.parseStartFailed({ ...base, holderPid: 4321 })?.holderPid,
    4321
  );
  assert.equal(W.parseStartFailed(base)?.holderPid, null);
  assert.equal(W.parseStartFailed({ ...base, holderPid: -1 })?.holderPid, null);
  assert.equal(
    W.parseStartFailed({ ...base, holderPid: "1" })?.holderPid,
    null
  );
});
