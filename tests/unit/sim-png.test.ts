// A chat's screenshot stood upright and kept small (lib/sim/png.ts), and a
// chat's points turned back onto the helper's unturned screen
// (lib/sim/chat-rules.ts unturnPoint).
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import zlib from "node:zlib";
import {
  decodePng,
  encodePng,
  fitShot,
  shrinkRgba,
  turnRgba,
  type Rgba,
} from "../../lib/sim/png";
import { unturnPoint, uprightPoints } from "../../lib/sim/chat-rules";
import { CHAT_SHOT_FULL_MAX } from "../../lib/sim/chat-types";
import { unturn } from "../../lib/sim/client/input";

const picture = (
  w: number,
  h: number,
  fill?: (x: number, y: number) => number[]
): Rgba => {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      data.set(
        fill ? fill(x, y) : [x & 255, y & 255, (x * y) & 255, 255],
        (y * w + x) * 4
      );
  return { width: w, height: h, data };
};

test("a PNG goes out and comes back the same, opaque or not", () => {
  for (const img of [
    picture(37, 21),
    picture(9, 5, (x, y) => [x * 20, y * 40, 7, (x + y) * 10]),
  ]) {
    const back = decodePng(encodePng(img));
    assert.ok(back);
    assert.equal(back!.width, img.width);
    assert.equal(back!.height, img.height);
    assert.deepEqual(Buffer.from(back!.data), Buffer.from(img.data));
  }
});

test("a grey PNG with every filter type is read", () => {
  // 3 x 5 grey, one row per filter, written by hand
  const w = 3;
  const rows = [
    [0, 10, 20, 30],
    [1, 5, 5, 5],
    [2, 1, 1, 1],
    [3, 0, 0, 0],
    [4, 0, 0, 0],
  ];
  const raw = Buffer.from(rows.flat());
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(rows.length, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  const chunk = (type: string, body: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    // The CRC isn't checked on reading
    return Buffer.concat([len, Buffer.from(type), body, Buffer.alloc(4)]);
  };
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  const img = decodePng(png)!;
  const grey = Array.from({ length: 15 }, (_, i) => img.data[i * 4]);
  assert.deepEqual(
    grey,
    [10, 20, 30, 5, 10, 15, 6, 11, 16, 3, 7, 11, 3, 7, 11]
  );
  assert.equal(decodePng(Buffer.from("not a png")), null);
});

test("turned clockwise: a quarter turn swaps the sides and four come back round", () => {
  const img = picture(4, 3);
  const t1 = turnRgba(img, 1);
  assert.equal(t1.width, 3);
  assert.equal(t1.height, 4);
  // The top left goes to the top right
  assert.deepEqual(
    Array.from(t1.data.subarray((0 * 3 + 2) * 4, (0 * 3 + 2) * 4 + 4)),
    Array.from(img.data.subarray(0, 4))
  );
  let back = img;
  for (let i = 0; i < 4; i++) back = turnRgba(back, 1);
  assert.deepEqual(Buffer.from(back.data), Buffer.from(img.data));
  assert.deepEqual(
    Buffer.from(turnRgba(turnRgba(img, 1), 3).data),
    Buffer.from(img.data)
  );
});

test("made smaller: each pixel the mean of the ones it covers", () => {
  const img = picture(4, 2, (x) => [x < 2 ? 0 : 200, 0, 0, 255]);
  const half = shrinkRgba(img, 2, 1);
  assert.equal(half.width, 2);
  assert.deepEqual(Array.from(half.data), [0, 0, 0, 255, 200, 0, 0, 255]);
});

test("a screenshot too big for a model is made smaller until it fits, never handed over as it is", () => {
  assert.ok(CHAT_SHOT_FULL_MAX <= 3.5 * 1024 * 1024, "base64 stays under 5 MB");
  // Noise compresses badly: about 1 MB as a PNG
  const noisy = {
    width: 520,
    height: 520,
    data: new Uint8Array(randomBytes(520 * 520 * 4)),
  };
  for (let i = 3; i < noisy.data.length; i += 4) noisy.data[i] = 255;
  const png = encodePng(noisy);
  assert.ok(png.length > 300_000);
  const fit = fitShot(png, { turn: 0, max: 300_000 });
  assert.ok(fit, "made to fit");
  assert.ok(fit!.data.length <= 300_000, `${fit!.data.length}`);
  assert.ok(fit!.width < 520 && fit!.width === fit!.height);
  assert.ok(decodePng(fit!.data));
  // Small enough and unturned: the same bytes
  assert.equal(fitShot(png, { turn: 0, max: png.length })!.data, png);
  // A long side asked for: made that size, then turned
  const long = fitShot(encodePng(picture(60, 120)), {
    turn: 1,
    max: 1e6,
    longSide: 40,
  })!;
  assert.deepEqual([long.width, long.height], [40, 20]);
});

test("a chat's point on the upright picture is the viewer's unturn of it", () => {
  const pts = { w: 420, h: 912 };
  for (const turn of [0, 1, 2, 3] as const) {
    const up = uprightPoints(pts, turn);
    assert.deepEqual(up, turn % 2 ? { w: 912, h: 420 } : pts);
    // The canvas box centred where the upright picture is
    const side = turn % 2 === 1;
    const canvas = side
      ? { x: (up.w - pts.w) / 2, y: (up.h - pts.h) / 2, w: pts.w, h: pts.h }
      : { x: 0, y: 0, w: pts.w, h: pts.h };
    for (const [x, y] of [
      [10, 20],
      [up.w / 2, up.h / 3],
      [up.w - 50, up.h - 70],
    ]) {
      const v = unturn(x, y, canvas, turn);
      const p = unturnPoint(x, y, pts, turn)!;
      assert.ok(Math.abs(p.x - (v.px - canvas.x)) < 1e-6, `${turn} x`);
      assert.ok(Math.abs(p.y - (v.py - canvas.y)) < 1e-6, `${turn} y`);
    }
    assert.equal(unturnPoint(up.w, 0, pts, turn), null);
    assert.equal(unturnPoint(-1, 0, pts, turn), null);
    // The upright edge stays on the screen once turned back
    const edge = unturnPoint(0, 0, pts, turn)!;
    assert.ok(edge.x < pts.w && edge.y < pts.h);
  }
});
