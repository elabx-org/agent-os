import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TouchTracker,
  contentRect,
  inside,
  toPoint,
  type PointerIn,
} from "../../lib/sim/client/input";
import { parseTouch } from "../../lib/sim/protocol";

// An iPhone 17 Pro's screen in points
const SW = 402;
const SH = 874;

test("contentRect: a portrait screen in a wide box is centred left to right", () => {
  const r = contentRect(1000, 500, SW, SH);
  assert.equal(r.h, 500);
  assert.equal(r.w, Math.floor((SW * 500) / SH));
  assert.equal(r.y, 0);
  assert.equal(r.x, Math.floor((1000 - r.w) / 2));
});

test("contentRect: a portrait screen in a tall box is centred top to bottom", () => {
  const r = contentRect(300, 1200, SW, SH);
  assert.equal(r.w, 300);
  assert.equal(r.x, 0);
  assert.ok(r.h <= 1200 && r.h > 600);
  assert.equal(r.y, Math.floor((1200 - r.h) / 2));
});

test("contentRect: keeps the shape at any size, nothing for an empty box", () => {
  for (const [w, h] of [
    [390, 600],
    [250, 520],
    [951, 669],
    [1, 1],
    [4000, 300],
  ]) {
    const r = contentRect(w, h, SW, SH);
    assert.ok(r.w <= w && r.h <= h, `${w}x${h} fits`);
    assert.ok(Math.abs(r.w / r.h - SW / SH) < 0.02 || r.w < 3, `${w}x${h}`);
  }
  assert.deepEqual(contentRect(0, 400, SW, SH), { x: 0, y: 0, w: 0, h: 0 });
  assert.deepEqual(contentRect(400, 400, 0, 0), { x: 0, y: 0, w: 0, h: 0 });
});

test("toPoint: corners, centre and the clamp at every edge", () => {
  const r = { x: 100, y: 20, w: 200, h: 400 };
  assert.deepEqual(toPoint(100, 20, r), { x: 0, y: 0 });
  assert.deepEqual(toPoint(300, 420, r), { x: 65535, y: 65535 });
  assert.deepEqual(toPoint(200, 220, r), { x: 32768, y: 32768 });
  assert.deepEqual(toPoint(-50, -50, r), { x: 0, y: 0 });
  assert.deepEqual(toPoint(5000, 5000, r), { x: 65535, y: 65535 });
  assert.deepEqual(toPoint(50, 220, r), { x: 0, y: 32768 });
});

test("inside: the letterbox around the picture is outside", () => {
  const r = contentRect(1000, 500, SW, SH);
  assert.equal(inside(r.x - 1, 250, r), false);
  assert.equal(inside(r.x + r.w + 1, 250, r), false);
  assert.equal(inside(r.x + 1, 250, r), true);
  assert.equal(inside(10, 10, { x: 0, y: 0, w: 0, h: 0 }), false);
});

const ev = (p: Partial<PointerIn>): PointerIn => ({
  pointerId: 1,
  isPrimary: true,
  pointerType: "touch",
  button: 0,
  px: 0,
  py: 0,
  ...p,
});

test("TouchTracker: down, moves held to one a frame, up at the last point", () => {
  const r = { x: 0, y: 0, w: 100, h: 200 };
  const t = new TouchTracker();
  const down = t.down(ev({ px: 50, py: 100 }), r)!;
  assert.equal(down.length, 16);
  assert.deepEqual(parseTouch(down), { phase: "down", x: 32768, y: 32768 });
  t.move(ev({ px: 60, py: 100 }), r);
  t.move(ev({ px: 70, py: 100 }), r);
  const m = t.flush()!;
  assert.equal(parseTouch(m)!.x, toPoint(70, 100, r).x);
  assert.equal(t.flush(), null, "nothing new, nothing sent");
  const up = t.up(ev({}), r);
  assert.equal(up.length, 1);
  assert.deepEqual(parseTouch(up[0]), {
    phase: "up",
    x: toPoint(70, 100, r).x,
    y: 32768,
  });
  assert.equal(t.active, false);
});

test("TouchTracker: a down in the letterbox, a second finger, a right click do nothing", () => {
  const r = { x: 100, y: 0, w: 100, h: 200 };
  const t = new TouchTracker();
  assert.equal(t.down(ev({ px: 50, py: 50 }), r), null);
  assert.equal(t.down(ev({ isPrimary: false, px: 150, py: 50 }), r), null);
  assert.equal(
    t.down(ev({ pointerType: "mouse", button: 2, px: 150, py: 50 }), r),
    null
  );
  assert.ok(t.down(ev({ pointerType: "pen", px: 150, py: 50 }), r));
  assert.equal(t.down(ev({ pointerId: 2, px: 150, py: 50 }), r), null);
  assert.deepEqual(t.up(ev({ pointerId: 2 }), r), [], "another pointer's up");
});

test("TouchTracker: a move off the picture stays on its edge; an up flushes the held move", () => {
  const r = { x: 0, y: 0, w: 100, h: 200 };
  const t = new TouchTracker();
  t.down(ev({ px: 10, py: 10 }), r);
  t.move(ev({ px: 500, py: -40 }), r);
  const out = t.up(ev({}), r);
  assert.equal(out.length, 2);
  assert.deepEqual(parseTouch(out[0]), { phase: "move", x: 65535, y: 0 });
  assert.deepEqual(parseTouch(out[1]), { phase: "up", x: 65535, y: 0 });
});

test("TouchTracker: release lifts a finger the panel lost", () => {
  const r = { x: 0, y: 0, w: 100, h: 100 };
  const t = new TouchTracker();
  assert.equal(t.release(), null);
  t.down(ev({ px: 20, py: 20 }), r);
  assert.equal(parseTouch(t.release()!)!.phase, "up");
  assert.equal(t.active, false);
});

// ---------- a turned picture ----------

test("turnedRects: a quarter turn swaps the shape and centres the canvas on it", async () => {
  const { turnedRects } = await import("../../lib/sim/client/input");
  // A tall surface in a wide box: upright it is letterboxed left and right
  const up = turnedRects(600, 400, 1000, 2000, 0);
  assert.deepEqual(up.shown, { x: 200, y: 0, w: 200, h: 400 });
  assert.equal(up.canvas, up.shown);
  // On its side it fills the width
  const side = turnedRects(600, 400, 1000, 2000, 1);
  assert.deepEqual(side.shown, { x: 0, y: 50, w: 600, h: 300 });
  assert.deepEqual(side.canvas, { x: 150, y: -100, w: 300, h: 600 });
  // The canvas and the shown picture share a centre
  assert.equal(
    side.canvas.x + side.canvas.w / 2,
    side.shown.x + side.shown.w / 2
  );
  assert.equal(
    side.canvas.y + side.canvas.h / 2,
    side.shown.y + side.shown.h / 2
  );
  assert.deepEqual(turnedRects(600, 400, 1000, 2000, 3), side);
  assert.deepEqual(turnedRects(600, 400, 1000, 2000, 2).shown, up.shown);
});

test("unturn: each corner of the turned picture is the right corner of the screen", async () => {
  const { turnedRects, unturn, toPoint } =
    await import("../../lib/sim/client/input");
  const at = (turn: 0 | 1 | 2 | 3, px: number, py: number) => {
    const { canvas } = turnedRects(600, 400, 1000, 2000, turn);
    const p = unturn(px, py, canvas, turn);
    const f = toPoint(p.px, p.py, canvas);
    return [Math.round(f.x / 65535), Math.round(f.y / 65535)];
  };
  // Turned once clockwise, the screen's top left is seen at the top right
  assert.deepEqual(at(1, 600, 50), [0, 0]);
  assert.deepEqual(at(1, 600, 350), [1, 0]);
  assert.deepEqual(at(1, 0, 350), [1, 1]);
  assert.deepEqual(at(1, 0, 50), [0, 1]);
  // Upside down
  assert.deepEqual(at(2, 400, 400), [0, 0]);
  assert.deepEqual(at(2, 200, 0), [1, 1]);
  // Three turns: the top left is seen at the bottom left
  assert.deepEqual(at(3, 0, 350), [0, 0]);
  assert.deepEqual(at(3, 600, 50), [1, 1]);
  // No turn changes nothing
  assert.deepEqual(at(0, 200, 0), [0, 0]);
  // The middle stays the middle
  const { canvas } = turnedRects(600, 400, 1000, 2000, 1);
  assert.deepEqual(unturn(300, 200, canvas, 1), { px: 300, py: 200 });
});

test("the shown turn is the Mac's plus the owner's added quarter turns", async () => {
  const { effectiveTurn } = await import("../../lib/sim/client/input");
  assert.equal(effectiveTurn(undefined, undefined), 0);
  assert.equal(effectiveTurn(undefined, 1), 1);
  assert.equal(effectiveTurn(2, 1), 3);
  assert.equal(effectiveTurn(0, 1), 1);
  assert.equal(effectiveTurn(3, undefined), 3);
  // Three added to one comes back upright
  assert.equal(effectiveTurn(3, 1), 0);
});

test("parseTurns keeps only real simulators and real turns", async () => {
  const { parseTurns } = await import("../../lib/sim/client/input");
  const id = "D2D62502-921D-42C6-8432-28207642E783";
  assert.deepEqual(parseTurns(JSON.stringify({ [id]: 1 })), { [id]: 1 });
  assert.deepEqual(
    parseTurns(JSON.stringify({ [id]: 7, x: 1, __proto__: 2 })),
    {}
  );
  assert.deepEqual(parseTurns(JSON.stringify({ [id]: 0 })), { [id]: 0 });
  assert.deepEqual(parseTurns("not json"), {});
  assert.deepEqual(parseTurns("[1]"), {});
  assert.deepEqual(parseTurns(null), {});
});

test("zoomRect: smaller about the middle, never larger than the fit", async () => {
  const { zoomRect, SIM_ZOOMS } = await import("../../lib/sim/client/input");
  const r = { x: 10, y: 20, w: 200, h: 400 };
  assert.equal(zoomRect(r, 1), r);
  assert.deepEqual(zoomRect(r, 0.5), { x: 60, y: 120, w: 100, h: 200 });
  assert.deepEqual(zoomRect(r, 3), r);
  assert.deepEqual(zoomRect(r, NaN), r);
  assert.equal(zoomRect(r, 0).w, 50);
  assert.equal(SIM_ZOOMS[0], 1);
});
