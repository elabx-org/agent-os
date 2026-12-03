// Picture quality (lib/sim/quality.ts): down at once when slow, up only
// after a calm busy while, size at most once per 10 s, pins, the link cap.
import test from "node:test";
import assert from "node:assert/strict";
import {
  H264_STEPS,
  JPEG_STEPS,
  LINK_CAP_BPS,
  RttMeter,
  StepController,
  h264Step,
  jpegStep,
  linkCap,
  startStep,
} from "../../lib/sim/quality";

const ctl = (
  o: Partial<ConstructorParameters<typeof StepController>[0]> = {}
) =>
  new StepController({
    ladder: "h264",
    pref: "auto",
    net: "wifi",
    h264Max: 0,
    now: 0,
    ...o,
  });

test("the ladders are the approved ones", () => {
  assert.deepEqual(
    H264_STEPS.map((s) => [s.label, s.side, s.fps, s.bitrate, s.window]),
    [
      ["Data saver", 684, 15, 300000, 2],
      ["Low", 912, 24, 600000, 2],
      ["Fair", 1368, 30, 1200000, 2],
      ["Good", 1368, 60, 2500000, 3],
      ["Sharp", 0, 60, 6000000, 3],
    ]
  );
  assert.deepEqual(
    JPEG_STEPS.map((s) => [s.label, s.side, s.quality, s.fps, s.window]),
    [
      ["Stills", 684, 50, 1, 1],
      ["Data saver", 684, 40, 3, 1],
      ["Low", 684, 50, 5, 2],
      ["Fair", 912, 55, 8, 2],
    ]
  );
  assert.equal(h264Step(9).step, 5);
  assert.equal(jpegStep(-1).step, 0);
});

test("start steps by connection and pins by pref", () => {
  const s = (
    pref: "auto" | "sharp" | "saver",
    net: "wifi" | "cellular" | "slow" | "unknown",
    h264Max = 0
  ) => startStep({ ladder: "h264", pref, net, h264Max });
  assert.deepEqual(s("auto", "wifi"), { step: 4, pinned: false });
  assert.deepEqual(s("auto", "unknown"), { step: 4, pinned: false });
  assert.deepEqual(s("auto", "cellular"), { step: 3, pinned: false });
  assert.deepEqual(s("auto", "slow"), { step: 2, pinned: false });
  assert.deepEqual(s("sharp", "slow"), { step: 5, pinned: true });
  assert.deepEqual(s("sharp", "wifi", 1368), { step: 4, pinned: true });
  assert.deepEqual(s("saver", "wifi"), { step: 1, pinned: true });
  assert.deepEqual(
    startStep({ ladder: "jpeg", pref: "auto", net: "wifi", h264Max: 0 }),
    { step: 3, pinned: false }
  );
  assert.deepEqual(
    startStep({ ladder: "jpeg", pref: "saver", net: "wifi", h264Max: 0 }),
    { step: 1, pinned: true }
  );
});

test("the meter: min RTT over 10 s, queue delay, latency rounded to 5", () => {
  const m = new RttMeter();
  m.add(0, 20, 3, 4);
  assert.equal(m.minRtt(), 20);
  assert.equal(m.queueDelay, 0);
  m.add(100, 60, 3, 4);
  assert.equal(m.queueDelay, 10);
  // latency = 20/2 + 10 + 4 + 3 = 27 → 25
  assert.equal(m.latencyMs(), 25);
  m.add(20_000, 50, 3, 4);
  assert.equal(m.minRtt(), 50, "older samples leave the window");
  assert.equal(m.fps(20_000), 1);
});

function feed(
  c: StepController,
  m: RttMeter,
  from: number,
  to: number,
  rtt: number,
  fps = 60,
  unacked = 0
) {
  const changes: { at: number; step: number; sizeStep: number }[] = [];
  for (let at = from; at < to; at += Math.round(1000 / fps)) {
    c.onFrame(at);
    m.add(at, rtt, 2);
    const ch = c.check(at, m, unacked);
    if (ch) changes.push({ at, ...ch });
  }
  return changes;
}

test("steps down when the queue delay holds over 120 ms for 500 ms, then waits 2 s", () => {
  const c = ctl();
  const m = new RttMeter();
  feed(c, m, 0, 1000, 20);
  assert.equal(c.step, 4);
  const ch = feed(c, m, 1000, 3500, 300);
  assert.equal(ch[0].step, 3);
  const firstDown = ch[0].at;
  assert.ok(
    firstDown - 1000 <= 1500,
    `stepped down after ${firstDown - 1000} ms`
  );
  assert.ok(ch.length < 2 || ch[1].at - firstDown >= 2000, "2 s between downs");
  assert.equal(c.slow(m), true);
});

test("two acks in a row over 400 ms step down at once", () => {
  const c = ctl();
  const m = new RttMeter();
  for (let i = 0; i < 20; i++) m.add(i * 10, 450, 1);
  // the min also rises, so queue delay stays low: only the 2-in-a-row rule
  assert.ok(m.queueDelay < 120);
  assert.deepEqual(c.check(200, m, 0), { step: 3, sizeStep: 3 });
});

test("an unacked picture older than 1.5 s steps down", () => {
  const c = ctl();
  const m = new RttMeter();
  m.add(0, 20, 1);
  assert.equal(c.check(100, m, 1400), null);
  assert.equal(c.check(200, m, 1600)?.step, 3);
});

test("steps up only after 6 s calm on a busy screen; an idle screen never", () => {
  const c = ctl({ net: "slow" });
  const m = new RttMeter();
  assert.equal(c.step, 2);
  // idle: a few pictures only
  for (let at = 0; at < 20_000; at += 1000) {
    c.onFrame(at);
    m.add(at, 20, 1);
    assert.equal(c.check(at, m, 0), null, `idle at ${at}`);
  }
  // busy: 24 fps for 7 s
  const ch = feed(c, m, 20_000, 27_500, 20, 24);
  assert.equal(ch[0]?.step, 3);
  // busy means half the step's fps over the last 6 s: 3 s at full rate
  assert.ok(ch[0].at - 20_000 >= 2500, String(ch[0].at));
});

test("the size changes at most once per 10 s; bitrate and fps move at once", () => {
  const c = ctl({ net: "unknown" }); // 4 (1368)
  const m = new RttMeter();
  m.add(0, 20, 1);
  // 4 → 3 keeps 1368: size moves with it
  assert.deepEqual(c.check(11_000, m, 2000), { step: 3, sizeStep: 3 });
  // 3 → 2 changes size: it may (more than 10 s since start)
  assert.deepEqual(c.check(13_500, m, 2000), { step: 2, sizeStep: 2 });
  // 2 → 1 changes size again within 10 s: the size waits
  assert.deepEqual(c.check(16_000, m, 2000), { step: 1, sizeStep: 2 });
  assert.equal(c.check(20_000, m, 0), null);
  assert.deepEqual(c.check(23_600, m, 0), { step: 1, sizeStep: 1 });
});

test("a pinned pref never moves; sharp on a slow link only says slow", () => {
  const c = ctl({ pref: "sharp" });
  const m = new RttMeter();
  feed(c, m, 0, 500, 20);
  const ch = feed(c, m, 500, 5000, 600, 60, 3000);
  assert.deepEqual(ch, []);
  assert.equal(c.step, 5);
  assert.equal(c.slow(m), true);
  // switching to auto starts from the connection's step
  assert.equal(c.setPref("auto", "cellular", 0, 6000)?.step, 3);
  assert.equal(c.pinned, false);
});

test("JPEG steps on its own ladder, down to stills", () => {
  const c = new StepController({
    ladder: "jpeg",
    pref: "auto",
    net: "wifi",
    h264Max: 0,
    now: 0,
  });
  const m = new RttMeter();
  m.add(0, 20, 1);
  let at = 0;
  for (const want of [2, 1, 0]) {
    at += 2500;
    assert.equal(c.check(at, m, 2000)?.step, want);
  }
  at += 2500;
  c.check(at, m, 2000);
  assert.equal(c.step, 0, "no lower than stills");
  assert.equal(c.label(), "Stills");
});

test("the link cap: under 8 Mbit/s for 1, 2 and 3 sessions; local viewers are free", () => {
  const total = (
    steps: Map<string, number>,
    s: { id: string; h264Link: number; jpegLink: number[] }[]
  ) =>
    s.reduce(
      (n, x) =>
        n +
        h264Step(steps.get(x.id)!).bitrate * x.h264Link +
        x.jpegLink.reduce((m, j) => m + jpegStep(j).estimate, 0),
      0
    );
  const one = [{ id: "a", ceiling: 5, h264Link: 1, jpegLink: [] }];
  assert.equal(linkCap(one).get("a"), 5);
  const twoViewers = [{ id: "a", ceiling: 5, h264Link: 2, jpegLink: [] }];
  assert.equal(linkCap(twoViewers).get("a"), 4);
  const local = [{ id: "a", ceiling: 5, h264Link: 0, jpegLink: [] }];
  assert.equal(linkCap(local).get("a"), 5);
  const two = [
    { id: "a", ceiling: 5, h264Link: 1, jpegLink: [] },
    { id: "b", ceiling: 5, h264Link: 1, jpegLink: [] },
  ];
  const t = linkCap(two);
  assert.ok(total(t, two) <= LINK_CAP_BPS);
  assert.deepEqual([...t.values()].sort(), [4, 4]);
  const three = [
    { id: "a", ceiling: 5, h264Link: 2, jpegLink: [3] },
    { id: "b", ceiling: 5, h264Link: 1, jpegLink: [] },
    { id: "c", ceiling: 4, h264Link: 1, jpegLink: [] },
  ];
  const t3 = linkCap(three);
  assert.ok(total(t3, three) <= LINK_CAP_BPS, String(total(t3, three)));
  // the cap limits the controller's ceiling
  const c = ctl();
  assert.equal(c.setCap(2, 100)?.step, 2);
});

test("after a slow spell: slow only while it is slow, lowered until it is back, the first step up within 8 s", () => {
  const c = ctl(); // auto on wifi: Good (4)
  const m = new RttMeter();
  feed(c, m, 0, 1000, 20);
  // 15 s with 600 ms round trips: down to Data saver
  feed(c, m, 1000, 16_000, 600, 60, 0);
  assert.equal(c.step, 1);
  assert.equal(c.lowered(), true);
  // the connection is fast again: not slow, still lowered while it climbs
  const ch = feed(c, m, 16_000, 60_000, 20, 60);
  assert.equal(m.slowNow(), false);
  assert.ok(ch[0] && ch[0].at - 16_000 <= 8000, `first step up ${ch[0]?.at}`);
  // one step every 6 s at most, back to where it started and on up
  assert.ok(c.step >= 4, String(c.step));
  assert.equal(c.lowered(), false);
  // a pinned Sharp on a slow link is slow, never "lowered"
  const p = ctl({ pref: "sharp" });
  const pm = new RttMeter();
  feed(p, pm, 0, 500, 20);
  feed(p, pm, 500, 5000, 600, 60);
  assert.equal(pm.slowNow() || p.step === 5, true);
  assert.equal(p.lowered(), false);
  // held down by the link cap is not "lowered" either
  const k = ctl();
  k.setCap(2, 0);
  assert.equal(k.step, 2);
  assert.equal(k.lowered(), false);
});
