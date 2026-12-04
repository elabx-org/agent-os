// The simulator's touch row: what goes in it, what goes under More, and that
// it fits without wrapping in the width there is.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TOUCH_GROUP_CHROME,
  touchRow,
  touchRowWidth,
} from "../../lib/sim/client/touch-row";
import type { SimButton } from "../../lib/sim/protocol";

const IPHONE: SimButton[] = ["home", "lock"];
const DUO: SimButton[] = [
  "home",
  "lock",
  "pose-closed",
  "pose-book",
  "pose-open",
];
const IPAD: SimButton[] = ["home", "lock", "rotate-left", "rotate-right"];

test("an iPhone: Home, Keyboard, Screenshot, then More; Lock under More", () => {
  const r = touchRow(IPHONE, { keyboard: true, width: 358 });
  assert.deepEqual(r.groups, [["home", "keyboard", "screenshot"], ["more"]]);
  assert.deepEqual(r.more, ["lock", "turn", "pause", "stop"]);
  assert.equal(r.size, 44);
  assert.equal(r.gap, 8);
});

test("no keyboard (no text input) and no Home: Screenshot alone, then More", () => {
  const r = touchRow([], { keyboard: false, width: 300 });
  assert.deepEqual(r.groups, [["screenshot"], ["more"]]);
  assert.deepEqual(r.more, ["turn", "pause", "stop"]);
});

test("a foldable on a phone: the poses get their own group", () => {
  const r = touchRow(DUO, { keyboard: true, width: 358 });
  assert.deepEqual(r.groups, [
    ["home", "keyboard", "screenshot"],
    ["pose-closed", "pose-book", "pose-open"],
    ["more"],
  ]);
  assert.deepEqual(r.more, ["lock", "turn", "pause", "stop"]);
  assert.ok(touchRowWidth(r.groups, r.size, r.gap) <= 358);
});

test("rotate buttons go under More, after Lock", () => {
  const r = touchRow(IPAD, { keyboard: false, width: 500 });
  assert.deepEqual(r.more, [
    "lock",
    "rotate-left",
    "rotate-right",
    "turn",
    "pause",
    "stop",
  ]);
});

test("gaps shrink before buttons, buttons before the poses move", () => {
  // 3 + 3 + 1 buttons in three groups
  const at = (size: number, gap: number) =>
    7 * size + 3 * TOUCH_GROUP_CHROME + 2 * gap;
  assert.equal(touchRow(DUO, { keyboard: true, width: at(44, 8) }).gap, 8);
  const tight = touchRow(DUO, { keyboard: true, width: at(44, 8) - 1 });
  assert.equal(tight.size, 44);
  assert.equal(tight.gap, 4);
  const smaller = touchRow(DUO, { keyboard: true, width: at(44, 4) - 1 });
  assert.equal(smaller.size, 40);
  assert.equal(smaller.groups.length, 3);
  const moved = touchRow(DUO, { keyboard: true, width: at(40, 2) - 1 });
  assert.deepEqual(moved.groups, [
    ["home", "keyboard", "screenshot"],
    ["more"],
  ]);
  assert.deepEqual(moved.more, [
    "lock",
    "pose-closed",
    "pose-book",
    "pose-open",
    "turn",
    "pause",
    "stop",
  ]);
  assert.equal(moved.size, 44);
});

test("never wider than 300px, at 40px or more a button, in any device", () => {
  for (const buttons of [[], IPHONE, DUO, IPAD, [...DUO, ...IPAD]] as const)
    for (const keyboard of [true, false])
      for (let width = 300; width <= 1000; width += 7) {
        const r = touchRow(buttons, { keyboard, width });
        assert.ok(r.size >= 40);
        assert.ok(
          touchRowWidth(r.groups, r.size, r.gap) <= width,
          `${buttons.join(",")} ${keyboard} at ${width}`
        );
        assert.deepEqual(r.groups.at(-1), ["more"]);
      }
});

test("not yet measured: the largest size, poses in the row", () => {
  const r = touchRow(DUO, { keyboard: false, width: 0 });
  assert.equal(r.size, 44);
  assert.equal(r.groups.length, 3);
});

test("every button is somewhere, once", () => {
  const r = touchRow([...DUO, ...IPAD], { keyboard: true, width: 300 });
  const all = [...r.groups.flat(), ...r.more];
  assert.equal(new Set(all).size, all.length);
  for (const b of [...DUO, "rotate-left", "rotate-right"])
    assert.ok(all.includes(b as never), b);
});
