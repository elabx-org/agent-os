// A simulator's screens from `xcrun devicectl device info displays`
// (lib/sim/displays.ts): the JSON read as data, the lit screen picked, and
// the rig's fake answering instead of xcrun.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEVICECTL_ORIENTATION,
  heldAfter,
  isPoseButton,
  orientationArgs,
  setOrientation,
  type XcrunRun,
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

test("devicectl's orientation: one fixed table, fixed arguments, nothing from a client", async () => {
  assert.deepEqual(DEVICECTL_ORIENTATION, {
    "turn-portrait": "portrait",
    "turn-left": "landscapeLeft",
    "turn-right": "landscapeRight",
  });
  const calls: { args: string[]; dir: string | null; ms: number }[] = [];
  let answer = true;
  const run: XcrunRun = async (args, dir, ms) => {
    calls.push({ args, dir, ms });
    return answer;
  };
  for (const [held, way] of [
    ["turn-portrait", "portrait"],
    ["turn-left", "landscapeLeft"],
    ["turn-right", "landscapeRight"],
  ] as const) {
    assert.equal(await setOrientation(UDID, held, "/Xcode.app", run), true);
    assert.deepEqual(calls.at(-1), {
      args: [
        "devicectl",
        "device",
        "orientation",
        "set",
        "--device",
        UDID,
        way,
        "--quiet",
        "--timeout",
        "5",
      ],
      dir: "/Xcode.app",
      ms: 8000,
    });
  }
  // A failure is false, once: no retry
  answer = false;
  const n = calls.length;
  assert.equal(await setOrientation(UDID, "turn-left", null, run), false);
  assert.equal(calls.length, n + 1);
  const throws: XcrunRun = async () => {
    throw new Error("spawn xcrun ENOENT");
  };
  assert.equal(await setOrientation(UDID, "turn-left", null, throws), false);
  // Never a way or UDID that isn't one
  for (const bad of [
    "portrait",
    "faceUp",
    "turn-up",
    "__proto__",
    "toString",
    "landscapeLeft; rm -rf /",
  ])
    assert.equal(
      await setOrientation(UDID, bad as "turn-left", null, run),
      false
    );
  assert.equal(
    await setOrientation("not-a-udid", "turn-left", null, run),
    false
  );
  assert.equal(
    await setOrientation(`${UDID} --evil`, "turn-left", null, run),
    false
  );
  assert.equal(calls.length, n + 1, "none of those reached xcrun");
  assert.equal(orientationArgs(UDID, "turn-up" as "turn-left"), null);
});

test("each way to rotate from each way it is held: the way devicectl is told", () => {
  const way = (
    turn: 0 | 1 | 2 | 3,
    direction: "left" | "right",
    inner = false
  ) =>
    orientationArgs(UDID, heldAfter({ turn, primary: !inner }, direction))!.at(
      6
    );
  assert.equal(way(0, "right"), "landscapeRight");
  assert.equal(way(0, "left"), "landscapeLeft");
  assert.equal(way(1, "right"), "landscapeLeft", "skips upside down");
  assert.equal(way(1, "left"), "portrait");
  assert.equal(way(3, "right"), "portrait");
  assert.equal(way(3, "left"), "landscapeRight", "skips upside down");
  // A foldable's inner screen reads a quarter turn on
  assert.equal(way(1, "right", true), "landscapeRight");
  assert.equal(way(1, "left", true), "landscapeLeft");
});

test("on the rig the fake's orientation answers, and never xcrun", async () => {
  const other = UDID.replace("B", "C");
  const third = UDID.replace("B", "D");
  resetFakeSim({
    name: "Mac Studio",
    devices: [
      {
        udid: UDID,
        name: "iPhone Duo",
        runtime: "iOS 27.2",
        state: "Booted",
        displays: [structuredClone(OUTER), structuredClone(INNER)],
        orientation: "works",
      },
      {
        udid: other,
        name: "iPhone 17 Pro",
        runtime: "iOS 27.1",
        state: "Booted",
        orientation: "fails",
      },
      { udid: third, name: "iPhone Air", runtime: "iOS 27.1", state: "Booted" },
    ],
    helper: ["/fake/helper.mjs"],
    still: "/fake/still.jpg",
  });
  try {
    assert.equal(await setOrientation(UDID, "turn-right"), true);
    const lit = (await readDisplays(UDID))!.find((d) => d.active)!;
    assert.equal(lit.turn, 1, "the lit screen turned as the helper would");
    assert.equal(await setOrientation(UDID, "turn-portrait"), true);
    assert.equal((await readDisplays(UDID))!.find((d) => d.active)!.turn, 0);
    assert.equal(await setOrientation(other, "turn-right"), false);
    // Left out: fails as an old Xcode's would
    assert.equal(await setOrientation(third, "turn-right"), false);
  } finally {
    resetFakeSim(undefined);
  }
});
