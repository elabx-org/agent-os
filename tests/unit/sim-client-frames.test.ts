// What the page takes from a machine (lib/sim/client/frames.ts PictureGate):
// a machine is less trusted than the page, so a picture config past a sane
// size, a picture that doesn't match its config, and more pictures at once
// than any window allows are dropped before anything is decoded.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  INFLIGHT_MAX,
  PictureGate,
  configOk,
  parsePicture,
} from "../../lib/sim/client/frames";
import type { VideoConfig } from "../../lib/sim/types";
import * as W from "../../lib/sim/wire";

const cfg = (o: Partial<VideoConfig> = {}): VideoConfig => ({
  stream: "jpeg",
  codec: "jpeg",
  width: 420,
  height: 912,
  surfaceWidth: 1260,
  surfaceHeight: 2736,
  encoder: null,
  hardware: null,
  ...o,
});

/** A JPEG header with just a SOF0 of this size */
const jpeg = (w: number, h: number) =>
  new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    h >> 8,
    h & 255,
    w >> 8,
    w & 255,
    3,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
  ]);

test("a config past a sane size is refused", () => {
  assert.equal(configOk(cfg()), true);
  assert.equal(configOk(cfg({ width: 2064, height: 2752 })), true, "iPad Pro");
  assert.equal(configOk(cfg({ width: 8000, height: 8000 })), false);
  assert.equal(configOk(cfg({ width: 4096, height: 4097 })), false);
  assert.equal(configOk(cfg({ surfaceWidth: 20000 })), false);
});

test("a JPEG must match its config, header and bytes alike", () => {
  const g = new PictureGate();
  const pic = (w: number, h: number, data = jpeg(w, h)) => ({
    kind: "jpeg" as const,
    width: w,
    height: h,
    data,
  });
  assert.equal(g.take(pic(420, 912)), false, "no config yet");
  assert.equal(g.config(cfg()), true);
  assert.equal(g.take(pic(420, 912)), true);
  g.done("jpeg");
  // the header says 420x912 but the bytes are 8000x8000
  assert.equal(g.take(pic(420, 912, jpeg(8000, 8000))), false);
  assert.equal(g.take(pic(8000, 8000)), false);
  assert.equal(g.take(pic(420, 912, new Uint8Array([1, 2, 3]))), false);
  // a refused config leaves the last good one
  assert.equal(g.config(cfg({ width: 8000, height: 8000 })), false);
  assert.equal(g.take(pic(420, 912)), true);
  g.done("jpeg");
});

test("never more than a window's worth at once, however many arrive", () => {
  const g = new PictureGate();
  g.config(cfg());
  let taken = 0;
  for (let i = 0; i < 400; i++)
    if (g.take({ kind: "jpeg", width: 420, height: 912, data: jpeg(420, 912) }))
      taken++;
  assert.equal(taken, INFLIGHT_MAX);
  g.done("jpeg");
  assert.equal(
    g.take({ kind: "jpeg", width: 420, height: 912, data: jpeg(420, 912) }),
    true,
    "room again once one is done"
  );
  // H.264 counts what the decoder holds
  g.config(
    cfg({ stream: "h264", codec: "avc1.42c028", width: 630, height: 1368 })
  );
  const h = {
    kind: "h264" as const,
    width: 630,
    height: 1368,
    data: new Uint8Array(4),
  };
  assert.equal(g.take(h, 0), true);
  assert.equal(g.take(h, INFLIGHT_MAX), false);
  assert.equal(g.take({ ...h, width: 8000 }, 0), false);
});

test("every picture the real helper recorded passes, in order, acked as it goes", () => {
  const frames = new W.FrameReader(W.SIM_MAX_OUT_BODY).push(
    new Uint8Array(
      fs.readFileSync(
        path.join(__dirname, "fixtures", "sim-helper", "session-27B52.bin")
      )
    )
  );
  const g = new PictureGate();
  const seen = { config: 0, h264: 0, jpeg: 0 };
  for (const f of frames) {
    if (![W.SIM_T_VIDEO_CONFIG, W.SIM_T_H264, W.SIM_T_JPEG].includes(f.type))
      continue;
    const p = parsePicture(W.viewerBody(f));
    assert.ok(p);
    if (p.kind === "config") {
      assert.equal(g.config(p.config), true);
      seen.config++;
      continue;
    }
    assert.equal(
      g.take(p, 0),
      true,
      `${p.kind} ${p.seq} ${p.width}x${p.height}`
    );
    if (p.kind === "jpeg") g.done("jpeg");
    seen[p.kind]++;
  }
  assert.ok(
    seen.config > 0 && seen.h264 > 0 && seen.jpeg > 0,
    JSON.stringify(seen)
  );
});
