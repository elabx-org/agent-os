// A simulator's screens from `xcrun devicectl device info displays`
// (lib/sim/displays.ts): the JSON read as data, the lit screen picked, and
// the rig's fake answering instead of xcrun.
import test from "node:test";
import assert from "node:assert/strict";
import {
  heldAfter,
  isPoseButton,
  mayFold,
  parseDisplays,
  pickDisplay,
  readDisplays,
  type SimDisplay,
} from "../../lib/sim/displays";
import { resetFakeSim } from "../../lib/sim/platform";

const UDID = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";

// What devicectl wrote for a closed iPhone Duo (Xcode 27.2)
const OUTER = {
  active: true,
  backlightState: "activeOn",
  bounds: [
    [0, 0],
    [1398, 2034],
  ],
  currentOrientation: "rot0",
  displayId: 1,
  name: "LCD",
  nativeOrientation: "rot0",
  nativeSize: [1398, 2034],
  pointScale: 3,
  primary: true,
  uniqueId: "a",
};
const INNER = {
  active: false,
  backlightState: "off",
  bounds: [
    [0, 0],
    [2007, 2853],
  ],
  currentOrientation: "rot90",
  displayId: 3,
  name: "LCD-1",
  nativeOrientation: "rot0",
  nativeSize: [2007, 2853],
  pointScale: 3,
  primary: false,
  uniqueId: "b",
};
const duo = (displays: unknown[]) => ({
  result: {
    backlightState: "activeOn",
    displays,
    orientation: {
      currentDeviceNonFlatOrientation: "portrait",
      currentDeviceOrientation: "portrait",
      currentDeviceOrientationLocked: false,
    },
  },
});

test("devicectl's displays are read as data", () => {
  assert.deepEqual(parseDisplays(duo([OUTER, INNER])), [
    {
      id: 1,
      active: true,
      primary: true,
      turn: 0,
      width: 1398,
      height: 2034,
    },
    {
      id: 3,
      active: false,
      primary: false,
      turn: 1,
      width: 2007,
      height: 2853,
    },
  ]);
  const turns = ["rot0", "rot90", "rot180", "rot270", "rot45", 7].map(
    (o) => parseDisplays(duo([{ ...OUTER, currentOrientation: o }]))![0].turn
  );
  assert.deepEqual(turns, [0, 1, 2, 3, 0, 0]);
  // No nativeSize: the bounds say
  const { nativeSize: _n, ...noSize } = OUTER;
  assert.equal(parseDisplays(duo([noSize]))![0].width, 1398);
});

test("unreadable output is null; unreadable displays are left out", () => {
  for (const bad of [
    null,
    "x",
    [],
    {},
    { result: null },
    { result: { displays: "no" } },
    { displays: [OUTER] },
  ])
    assert.equal(parseDisplays(bad), null, JSON.stringify(bad));
  assert.deepEqual(
    parseDisplays(
      duo([
        null,
        "LCD",
        { ...OUTER, displayId: "1" },
        { ...OUTER, displayId: -1 },
        { ...OUTER, displayId: 1.5 },
        { ...OUTER, active: "yes" },
        { ...INNER, nativeSize: [0, 1], bounds: "x" },
        { ...INNER, displayId: 3, active: true },
      ])
    )!.map((d) => [d.id, d.active, d.width]),
    // the first readable display 3 is kept, without a size; the repeat goes
    [[3, false, 0]]
  );
  // At most 8 looked at
  const many = Array.from({ length: 20 }, (_, i) => ({
    ...INNER,
    displayId: i,
  }));
  assert.equal(parseDisplays(duo(many))!.length, 8);
});

const d = (id: number, active: boolean, primary = false): SimDisplay => ({
  id,
  active,
  primary,
  turn: 0,
  width: 1,
  height: 1,
});

test("the lit screen is streamed; when that isn't clear, the helper picks", () => {
  assert.equal(pickDisplay([d(1, true, true), d(3, false)])?.id, 1);
  assert.equal(pickDisplay([d(1, false, true), d(3, true)])?.id, 3);
  // An ordinary iPhone: its one screen
  assert.equal(pickDisplay([d(1, true, true)])?.id, 1);
  // Both lit: the primary one
  assert.equal(pickDisplay([d(1, true), d(3, true, true)])?.id, 3);
  assert.equal(pickDisplay([d(1, true), d(3, true)]), null);
  assert.equal(pickDisplay([d(1, true, true), d(3, true, true)]), null);
  assert.equal(pickDisplay([d(1, false), d(3, false)]), null);
  assert.equal(pickDisplay([]), null);
  assert.equal(pickDisplay(null), null);
});

test("on the rig the fake's displays answer, and never xcrun", async () => {
  resetFakeSim({
    name: "Mac Studio",
    devices: [
      {
        udid: UDID,
        name: "iPhone Duo",
        runtime: "iOS 27.2",
        state: "Booted",
        displays: [OUTER, INNER],
      },
      {
        udid: UDID.replace("B", "C"),
        name: "iPhone 17 Pro",
        runtime: "iOS 27.1",
        state: "Booted",
      },
    ],
    helper: ["/fake/helper.mjs"],
    still: "/fake/still.jpg",
  });
  try {
    assert.deepEqual(
      (await readDisplays(UDID))?.map((x) => x.id),
      [1, 3]
    );
    // No displays in the description: as if devicectl failed
    assert.equal(await readDisplays(UDID.replace("B", "C")), null);
    assert.equal(await readDisplays("not-a-udid"), null);
  } finally {
    resetFakeSim(undefined);
  }
});

test("a quarter turn is worked out from the lit screen, and never lands upside down", () => {
  const at = (turn: 0 | 1 | 2 | 3, inner: 0 | 1 = 0) => ({
    turn,
    primary: !inner,
  });
  // The outer screen, made upright
  assert.equal(heldAfter(at(0), "right"), "turn-right");
  assert.equal(heldAfter(at(0), "left"), "turn-left");
  assert.equal(heldAfter(at(1), "left"), "turn-portrait");
  assert.equal(heldAfter(at(1), "right"), "turn-left");
  assert.equal(heldAfter(at(3), "right"), "turn-portrait");
  assert.equal(heldAfter(at(3), "left"), "turn-right");
  // A foldable's inner screen reads a quarter turn on: upright is rot90
  assert.equal(heldAfter(at(1, 1), "right"), "turn-right");
  assert.equal(heldAfter(at(2, 1), "left"), "turn-portrait");
  assert.equal(heldAfter(at(0, 1), "right"), "turn-portrait");
  // Nothing known about the screen: as if upright
  assert.equal(heldAfter(null, "right"), "turn-right");
});

test("poses only for a device with two screens; unknown leaves it to the helper", () => {
  assert.equal(mayFold(1), false, "an iPhone 17e has one screen");
  assert.equal(mayFold(0), false);
  assert.equal(mayFold(2), true, "the iPhone Duo has two");
  assert.equal(mayFold(null), true);
  assert.ok(isPoseButton("pose-book"));
  assert.ok(!isPoseButton("turn-portrait"));
  assert.ok(!isPoseButton("home"));
});
