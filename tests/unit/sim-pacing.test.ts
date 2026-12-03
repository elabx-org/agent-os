// The ack window (lib/sim/pacing.ts): never more than W pictures in flight
// to any viewer, whatever the order of pictures, acks, stalls and joins.
import test from "node:test";
import assert from "node:assert/strict";
import {
  KeyLimiter,
  ack,
  choosePacer,
  fellBehind,
  helperAckTarget,
  newPace,
  noteCatchUp,
  offerH264,
  offerJpeg,
  oldestAge,
  resetPace,
  stalled,
  type PaceViewer,
  type PacerCandidate,
} from "../../lib/sim/pacing";

const viewer = (id: string, mode: "h264" | "jpeg" = "h264"): PaceViewer => ({
  id,
  visible: true,
  mode,
  v: newPace(),
  j: newPace(),
  catchUp: false,
  catchUpTimes: [],
});

// A small seeded random, so a failure repeats
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test("invariant: sent minus acked never passes W, over 10,000 random events", () => {
  for (const seed of [1, 2, 3]) {
    const r = rng(seed);
    const viewers = [viewer("a"), viewer("b"), viewer("c", "jpeg")];
    let seq = 0;
    let jseq = 0;
    let at = 0;
    let w = 3;
    const inFlight = new Map<string, number[]>();
    for (let i = 0; i < 10_000; i++) {
      at += Math.floor(r() * 40);
      const x = r();
      if (x < 0.35) {
        seq++;
        const key = r() < 0.05;
        for (const v of viewers) {
          const o = offerH264(v, { seq, key }, w, at);
          if (o === "sent")
            inFlight.set(v.id + "v", [
              ...(inFlight.get(v.id + "v") ?? []),
              seq,
            ]);
        }
      } else if (x < 0.45) {
        jseq++;
        for (const v of viewers) {
          if (offerJpeg(v, jseq, 2, at))
            inFlight.set(v.id + "j", [
              ...(inFlight.get(v.id + "j") ?? []),
              jseq,
            ]);
        }
      } else if (x < 0.8) {
        // an ack of something in flight (or a bad one)
        const v = viewers[Math.floor(r() * viewers.length)];
        const key = v.id + (v.mode === "h264" ? "v" : "j");
        const list = inFlight.get(key) ?? [];
        const p = v.mode === "h264" ? v.v : v.j;
        if (list.length && r() < 0.9) {
          const s = list[Math.floor(r() * list.length)];
          ack(p, s, at);
          inFlight.set(
            key,
            list.filter((q) => q > s)
          );
        } else {
          ack(p, Math.floor(r() * 100000), at);
        }
      } else if (x < 0.85) {
        // hide, show, or a stall: nothing acked for a while
        const v = viewers[Math.floor(r() * viewers.length)];
        v.visible = !v.visible;
        if (v.visible) v.catchUp = true;
      } else if (x < 0.9) {
        w = r() < 0.5 ? 2 : 3;
      } else if (x < 0.92) {
        // a viewer reconnects: a new pace
        const v = viewers[Math.floor(r() * viewers.length)];
        v.v = newPace();
        v.j = newPace();
        v.catchUp = true;
        inFlight.delete(v.id + "v");
        inFlight.delete(v.id + "j");
      } else {
        at += 2000; // a stall
      }
      for (const v of viewers) {
        assert.ok(
          v.v.unacked.size <= 3,
          `seed ${seed} step ${i} ${v.id} v ${v.v.unacked.size}`
        );
        assert.ok(v.j.unacked.size <= 2, `seed ${seed} step ${i} ${v.id} j`);
        assert.ok(v.v.ackedSeq <= v.v.sentSeq);
      }
    }
  }
});

test("a full window puts a viewer in catch-up; only a key frame resumes it", () => {
  const v = viewer("a");
  assert.equal(offerH264(v, { seq: 1, key: true }, 2, 0), "sent");
  assert.equal(offerH264(v, { seq: 2, key: false }, 2, 1), "sent");
  assert.equal(offerH264(v, { seq: 3, key: false }, 2, 2), "catch_up");
  assert.equal(v.catchUp, true);
  ack(v.v, 2, 10);
  assert.equal(
    offerH264(v, { seq: 4, key: false }, 2, 11),
    "skip",
    "a delta after a gap can't be decoded"
  );
  assert.equal(offerH264(v, { seq: 5, key: true }, 2, 12), "sent");
  assert.equal(v.catchUp, false);
  assert.equal(offerH264(v, { seq: 6, key: false }, 2, 13), "sent");
});

test("hidden viewers and the wrong mode get nothing", () => {
  const v = viewer("a");
  v.visible = false;
  assert.equal(offerH264(v, { seq: 1, key: true }, 3, 0), "skip");
  const j = viewer("j", "jpeg");
  assert.equal(offerH264(j, { seq: 1, key: true }, 3, 0), "skip");
  assert.equal(offerJpeg(viewer("h"), 1, 2, 0), false);
});

test("acks only move up within (acked, sent]; bad ones are counted", () => {
  const v = viewer("a");
  offerH264(v, { seq: 5, key: true }, 3, 0);
  offerH264(v, { seq: 6, key: false }, 3, 10);
  assert.equal(ack(v.v, 7, 20), null);
  assert.equal(ack(v.v, 6, 20), 10);
  assert.equal(v.v.unacked.size, 0, "an ack acknowledges everything below it");
  assert.equal(ack(v.v, 5, 21), null);
  assert.equal(v.v.badAcks, 2);
  resetPace(v.v);
  assert.equal(v.v.sentSeq, 0);
});

test("JPEG: each viewer gets the newest when it has room, older ones are dropped", () => {
  const v = viewer("a", "jpeg");
  assert.equal(offerJpeg(v, 1, 1, 0), true);
  assert.equal(offerJpeg(v, 2, 1, 1), false);
  assert.equal(offerJpeg(v, 3, 1, 2), false);
  ack(v.j, 1, 3);
  assert.equal(offerJpeg(v, 2, 1, 4), true, "the next offered");
  assert.equal(offerJpeg(v, 2, 1, 4), false, "never twice");
});

test("a follower with a picture older than a second falls behind", () => {
  const v = viewer("a");
  offerH264(v, { seq: 1, key: true }, 3, 0);
  assert.equal(fellBehind(v, 900), false);
  assert.equal(fellBehind(v, 1001), true);
  assert.equal(oldestAge(v.v, 1500), 1500);
});

test("three catch-ups in 30 s switch the viewer to JPEG", () => {
  const v = viewer("a");
  assert.equal(noteCatchUp(v, 0), false);
  assert.equal(noteCatchUp(v, 10_000), false);
  assert.equal(noteCatchUp(v, 20_000), true);
  const w = viewer("b");
  noteCatchUp(w, 0);
  noteCatchUp(w, 10_000);
  assert.equal(noteCatchUp(w, 30_001), false, "the first has aged out");
  assert.equal(noteCatchUp(w, 31_000), true);
});

test("forced key frames: one per 3 s, a join doesn't wait", () => {
  const k = new KeyLimiter();
  assert.equal(k.allow(0), true);
  assert.equal(k.allow(1000), false);
  assert.equal(k.allow(1000, true), true);
  assert.equal(k.allow(3500), false);
  assert.equal(k.allow(4001), true);
});

test("a stall closes after 10 s with pictures unacknowledged", () => {
  const v = viewer("a");
  assert.equal(stalled(v.v, 100_000), false, "nothing in flight");
  offerH264(v, { seq: 1, key: true }, 3, 0);
  assert.equal(stalled(v.v, 10_000), false);
  assert.equal(stalled(v.v, 10_001), true);
  offerH264(v, { seq: 2, key: false }, 3, 9_000);
  ack(v.v, 1, 9_500);
  assert.equal(stalled(v.v, 15_000), false);
  assert.equal(stalled(v.v, 19_501), true);
});

const cand = (id: string, o: Partial<PacerCandidate> = {}): PacerCandidate => ({
  id,
  visible: true,
  mode: "h264",
  lastInputAt: null,
  focused: false,
  focusedAt: null,
  area: 100,
  joinedAt: 0,
  ...o,
});

test("the pacer: last input, then last focus, then biggest screen, then earliest", () => {
  const now = 100_000;
  assert.equal(choosePacer([], now), null);
  assert.equal(
    choosePacer(
      [cand("a", { visible: false }), cand("j", { mode: "jpeg" })],
      now
    ),
    null
  );
  // biggest screen, ties to the earliest
  assert.equal(
    choosePacer([cand("a", { area: 10 }), cand("b", { area: 20 })], now),
    "b"
  );
  assert.equal(
    choosePacer([cand("a", { joinedAt: 2 }), cand("b", { joinedAt: 1 })], now),
    "b"
  );
  // focus beats size
  assert.equal(
    choosePacer(
      [
        cand("a", { area: 999 }),
        cand("b", { focused: true, focusedAt: 5 }),
        cand("c", { focused: true, focusedAt: 9 }),
      ],
      now
    ),
    "c"
  );
  // input in the last minute beats focus; old input doesn't count
  assert.equal(
    choosePacer(
      [
        cand("a", { focused: true, focusedAt: 9 }),
        cand("b", { lastInputAt: now - 1000 }),
      ],
      now
    ),
    "b"
  );
  assert.equal(
    choosePacer(
      [
        cand("a", { focused: true, focusedAt: 9 }),
        cand("b", { lastInputAt: now - 61_000 }),
      ],
      now
    ),
    "a"
  );
});

test("the helper is acked from the pacer, or to the newest when the pacer holds nothing", () => {
  const p = newPace();
  assert.equal(helperAckTarget(null, 5, 0), 5);
  p.unacked.set(4, 0);
  p.sentSeq = 4;
  p.ackedSeq = 3;
  assert.equal(helperAckTarget(p, 5, 0), 3);
  assert.equal(helperAckTarget(p, 5, 3), null, "never twice, never back");
  p.unacked.clear();
  assert.equal(helperAckTarget(p, 6, 3), 6);
});
