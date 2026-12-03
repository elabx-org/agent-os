// The still-picture fallback (lib/sim/stills.ts).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as W from "../../lib/sim/wire";
import { viewerVideo } from "../../lib/sim/protocol";
import { StillLimiter, jpegSize, jpegViewerFrame } from "../../lib/sim/stills";

const session = new W.FrameReader(W.SIM_MAX_OUT_BODY).push(
  new Uint8Array(
    fs.readFileSync(
      path.join(__dirname, "fixtures", "sim-helper", "session-27B52.bin")
    )
  )
);

test("the size of a real JPEG from the helper", () => {
  const jpegs = session
    .filter((f) => f.type === W.SIM_T_JPEG)
    .map((f) => W.decodeVideo(f)!);
  assert.ok(jpegs.length >= 1);
  for (const j of jpegs)
    assert.deepEqual(jpegSize(j.data), { width: j.width, height: j.height });
});

test("not a JPEG, or a cut one, has no size", () => {
  assert.equal(jpegSize(new Uint8Array([1, 2, 3, 4])), null);
  assert.equal(jpegSize(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2])), null);
  assert.equal(
    jpegSize(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8])),
    null
  );
});

test("a still travels as a JPEG picture the page reads", () => {
  const data = new Uint8Array([0xff, 0xd8, 1, 2]);
  const msg = viewerVideo(jpegViewerFrame(7, data, 100, 200, 123));
  const v = W.decodeVideo(W.parseViewerBinary(msg)!)!;
  assert.equal(v.stream, "jpeg");
  assert.equal(v.seq, 7);
  assert.equal(v.key, true);
  assert.deepEqual([v.width, v.height, v.captureUs], [100, 200, 123]);
  assert.deepEqual(v.data, data);
});

test("at most 2 screenshots a second for the Mac", () => {
  const l = new StillLimiter();
  assert.deepEqual(
    [l.allow(0), l.allow(10), l.allow(20), l.allow(1001)],
    [true, true, false, true]
  );
});
