/** The stream header rewrite that lets a decoder show each picture at once */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { keyShowAtOnce, spsShowAtOnce } from "../../lib/sim/sps";
import {
  annexbNals,
  codecFromSps,
  decodeVideo,
  FrameReader,
} from "../../lib/sim/wire";

/** Reads back what a header says, with a reader written apart from sps.ts */
function read(sps: Uint8Array) {
  const raw: number[] = [];
  let zeros = 0;
  for (const b of sps) {
    if (zeros >= 2 && b === 3) {
      zeros = 0;
      continue;
    }
    raw.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  const bits = raw
    .slice(4)
    .map((b) => b.toString(2).padStart(8, "0"))
    .join("");
  let p = 0;
  const u = (n: number) => {
    const v = n ? parseInt(bits.slice(p, p + n), 2) : 0;
    p += n;
    return v;
  };
  const ue = () => {
    let z = 0;
    while (bits[p] === "0") {
      z++;
      p++;
    }
    p++;
    return 2 ** z - 1 + u(z);
  };
  ue();
  ue();
  const poc = ue();
  if (poc === 0) ue();
  const refs = ue();
  u(1);
  const mbW = ue() + 1;
  const mbH = ue() + 1;
  if (!u(1)) u(1);
  u(1);
  const crop = u(1) ? [ue(), ue(), ue(), ue()] : null;
  const out = {
    refs,
    mbW,
    mbH,
    crop,
    vui: u(1) === 1,
    colour: null as number | null,
    reorder: null as number | null,
    buffering: null as number | null,
    stop: "",
  };
  if (!out.vui) return out;
  if (u(1) && u(8) === 255) u(32);
  if (u(1)) u(1);
  if (u(1)) {
    u(4);
    if (u(1)) out.colour = u(24);
  }
  if (u(1)) {
    ue();
    ue();
  }
  if (u(1)) u(65);
  assert.equal(u(1), 0, "no HRD in these tests");
  assert.equal(u(1), 0, "no HRD in these tests");
  u(1);
  if (u(1)) {
    u(1);
    ue();
    ue();
    ue();
    ue();
    out.reorder = ue();
    out.buffering = ue();
  }
  out.stop = bits.slice(p);
  return out;
}

const FIXTURE = path.join(
  __dirname,
  "fixtures",
  "sim-helper",
  "session-27B52.bin"
);

function realKey(): Uint8Array {
  const frames = new FrameReader(1 << 24).push(fs.readFileSync(FIXTURE));
  for (const f of frames) {
    const v = decodeVideo(f);
    if (v && v.stream === "h264" && v.key) return v.data;
  }
  throw new Error("no key picture in the fixture");
}

test("the real helper's header gets 'no reordering' and keeps everything else", () => {
  const key = realKey();
  const sps = annexbNals(key).find((n) => (n[0] & 0x1f) === 7)!;
  const before = read(sps);
  assert.equal(before.vui, true);
  assert.equal(before.reorder, null, "VideoToolbox leaves it unsaid");

  const next = spsShowAtOnce(sps)!;
  const after = read(next);
  assert.equal(after.reorder, 0);
  assert.equal(after.buffering, Math.max(1, before.refs));
  assert.match(after.stop, /^10*$/, "ends with the stop bit and padding");
  assert.deepEqual(
    { ...after, reorder: null, buffering: null, stop: "" },
    { ...before, stop: "" }
  );
  assert.equal(codecFromSps(next), codecFromSps(sps));
  assert.equal(spsShowAtOnce(next), null, "a second pass changes nothing");
});

test("a key picture: only the header changes, every other unit is byte for byte", () => {
  const key = realKey();
  const fixed = keyShowAtOnce(key);
  assert.notEqual(fixed, key);
  const a = annexbNals(key);
  const b = annexbNals(fixed);
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) {
    if ((a[i][0] & 0x1f) === 7) assert.notDeepEqual(b[i], a[i]);
    else assert.deepEqual(b[i], a[i]);
  }
  assert.equal(keyShowAtOnce(fixed), fixed, "already rewritten: same array");
});

test("a header with no VUI gets one that only says 'no reordering'", () => {
  // Baseline 3.0, 320x240, one reference picture, no VUI
  const sps = Uint8Array.from([0x67, 0x42, 0xc0, 0x1e, 0xda, 0x05, 0x07, 0xc4]);
  const before = read(sps);
  assert.equal(before.vui, false);
  const after = read(spsShowAtOnce(sps)!);
  assert.equal(after.vui, true);
  assert.equal(after.reorder, 0);
  assert.equal(after.buffering, 1);
  assert.equal(after.mbW, before.mbW);
  assert.equal(after.mbH, before.mbH);
});

test("bytes that would look like a start code are guarded again", () => {
  const key = realKey();
  for (const n of annexbNals(keyShowAtOnce(key))) {
    if ((n[0] & 0x1f) !== 7) continue;
    for (let i = 0; i + 2 < n.length; i++)
      assert.ok(
        !(n[i] === 0 && n[i + 1] === 0 && n[i + 2] <= 2),
        "no bare 00 00 0x inside the header"
      );
  }
});

test("anything it can't read is sent on as it came", () => {
  assert.equal(spsShowAtOnce(new Uint8Array(0)), null);
  assert.equal(spsShowAtOnce(Uint8Array.from([0x68, 1, 2, 3, 4])), null);
  // High profile: its header has more fields; left alone
  assert.equal(
    spsShowAtOnce(Uint8Array.from([0x67, 0x64, 0x00, 0x1e, 0xac, 0xd9])),
    null
  );
  // Cut short
  assert.equal(
    spsShowAtOnce(Uint8Array.from([0x67, 0x42, 0xc0, 0x1e, 0xda])),
    null
  );
  const junk = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(keyShowAtOnce(junk), junk);
  const delta = Uint8Array.from([0, 0, 0, 1, 0x41, 9, 9, 9]);
  assert.equal(keyShowAtOnce(delta), delta);
});
