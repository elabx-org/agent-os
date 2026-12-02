import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SPLIT_DEFAULT,
  SPLIT_MIN_CHAT,
  SPLIT_MIN_TERM,
  SPLIT_STEP,
  chatWidth,
  edgeRatio,
  keepRatio,
  minTerm,
  parseSplit,
  ratioFor,
  splitFits,
  splitMode,
  splitColumns,
  splitOffered,
  splitRange,
  splitWanted,
  stepRatio,
  type SplitInput,
} from "../../lib/split";

const base: SplitInput = {
  newLook: true,
  on: true,
  layout: "desktop",
  viewMode: "chat",
  width: 1200,
  duoPages: false,
};

test("splitFits: both minimums and the line, nothing less", () => {
  assert.equal(SPLIT_MIN_CHAT, 320);
  // About 60 columns at 13px, so Claude Code's own lines don't wrap
  assert.equal(SPLIT_MIN_TERM, 480);
  assert.equal(splitFits(800), false);
  assert.equal(splitFits(801), true);
  assert.equal(splitFits(1600), true);
  // The minimums follow the text size
  assert.equal(minTerm(20), 600);
  assert.equal(splitFits(900, 20), false);
  assert.equal(splitFits(1001, 20), true);
});

test("chatWidth: the ratio, clamped so each side keeps its minimum", () => {
  assert.equal(chatWidth(1200, SPLIT_DEFAULT), 648);
  // A narrow pane: the terminal keeps its 480 and the line
  assert.equal(chatWidth(856, SPLIT_DEFAULT), 375);
  assert.equal(chatWidth(1200, 0.05), SPLIT_MIN_CHAT);
  assert.equal(chatWidth(1200, 0.99), 1200 - SPLIT_MIN_TERM - 1);
  // Too narrow: the chat minimum wins (the pane falls back before this)
  assert.equal(chatWidth(500, 0.5), SPLIT_MIN_CHAT);
  // In rem: a bigger text size keeps bigger sides
  assert.equal(chatWidth(1200, 0.05, 20), 400);
  assert.equal(chatWidth(1200, 0.99, 20), 1200 - 600 - 1);
});

test("splitColumns: the browser keeps both minimums in the same frame", () => {
  assert.equal(
    splitColumns(0.54),
    "clamp(20rem, 54%, calc(100% - 30rem - 1px)) 1px minmax(0,1fr)"
  );
  assert.match(splitColumns(1 / 3), /33\.333%/);
});

test("splitRange: the divider's real limits, for screen readers", () => {
  assert.deepEqual(splitRange(1400), { min: 23, max: 66 });
  assert.deepEqual(splitRange(0), { min: 0, max: 100 });
});

test("ratioFor and stepRatio: a drag or a key press lands inside the limits", () => {
  assert.equal(ratioFor(1000, 500), 0.5);
  assert.equal(ratioFor(1000, 100), SPLIT_MIN_CHAT / 1000);
  assert.equal(ratioFor(1000, 990), (1000 - SPLIT_MIN_TERM - 1) / 1000);
  assert.equal(ratioFor(0, 10), SPLIT_DEFAULT);
  const r = ratioFor(1400, 700);
  assert.equal(chatWidth(1400, stepRatio(r, 1400, 1)), 700 + SPLIT_STEP);
  assert.equal(chatWidth(1400, stepRatio(r, 1400, -1)), 700 - SPLIT_STEP);
  assert.equal(
    stepRatio(edgeRatio(1000, "min"), 1000, -1),
    edgeRatio(1000, "min")
  );
  assert.equal(chatWidth(1000, edgeRatio(1000, "max")), 519);
});

test("the edges are remembered on a wide screen", () => {
  // Home on a 2000px pane: 320/2000 = 0.16, which loadSplit reads back
  const edge = edgeRatio(2000, "min");
  assert.equal(edge, 0.16);
  assert.equal(
    parseSplit(JSON.stringify({ on: true, ratio: keepRatio(edge) })).ratio,
    edge
  );
  const far = edgeRatio(3000, "max");
  assert.equal(
    parseSplit(JSON.stringify({ on: true, ratio: keepRatio(far) })).ratio,
    far
  );
  assert.equal(keepRatio(0.01), 0.05);
  assert.equal(keepRatio(0.999), 0.95);
});

test("parseSplit: tolerant, defaults for anything odd", () => {
  assert.deepEqual(parseSplit(null), { on: false, ratio: SPLIT_DEFAULT });
  assert.deepEqual(parseSplit("{bad"), { on: false, ratio: SPLIT_DEFAULT });
  assert.deepEqual(parseSplit("null"), { on: false, ratio: SPLIT_DEFAULT });
  assert.deepEqual(parseSplit('{"on":true,"ratio":0.6}'), {
    on: true,
    ratio: 0.6,
  });
  assert.deepEqual(parseSplit('{"on":"yes","ratio":0.97}'), {
    on: false,
    ratio: SPLIT_DEFAULT,
  });
});

test("splitMode: off whenever New look is off or the choice is off", () => {
  assert.equal(splitMode({ ...base, newLook: false }), "off");
  assert.equal(splitMode({ ...base, newLook: false, duoPages: true }), "off");
  assert.equal(splitMode({ ...base, on: false }), "off");
});

test("splitMode: desk when there is room, silent fallback when not", () => {
  assert.equal(splitMode(base), "desk");
  assert.equal(splitMode({ ...base, viewMode: "terminal" }), "desk");
  assert.equal(splitMode({ ...base, width: 800 }), "off");
  assert.equal(splitMode({ ...base, width: 1000, rem: 20 }), "off");
  assert.equal(splitMode({ ...base, width: 1001, rem: 20 }), "desk");
  assert.equal(splitMode({ ...base, width: 0 }), "off");
  for (const v of ["files", "git", "agents"])
    assert.equal(splitMode({ ...base, viewMode: v }), "off", v);
});

test("splitMode: the open Duo uses its pages; phones and the closed Duo never split", () => {
  assert.equal(
    splitMode({ ...base, layout: "duo-open", duoPages: true, width: 0 }),
    "pages"
  );
  assert.equal(
    splitMode({ ...base, layout: "duo-open", duoPages: false }),
    "off"
  );
  for (const layout of ["phone", "duo-closed", "tabletop", "book"])
    assert.equal(splitMode({ ...base, layout }), "off", layout);
  assert.equal(splitOffered("desktop"), true);
  assert.equal(splitOffered("duo-open"), true);
  assert.equal(splitOffered("phone"), false);
  assert.equal(splitOffered("book"), false);
});

test("splitWanted: the Pane and the open Duo's pages ask the same thing", () => {
  const want = {
    newLook: true,
    on: true,
    hasSession: true,
    paused: false,
    viewMode: "chat",
  };
  assert.equal(splitWanted(want), true);
  assert.equal(splitWanted({ ...want, viewMode: "terminal" }), true);
  assert.equal(splitWanted({ ...want, paused: true }), false);
  assert.equal(splitWanted({ ...want, hasSession: false }), false);
  assert.equal(splitWanted({ ...want, newLook: false }), false);
  assert.equal(splitWanted({ ...want, on: false }), false);
  assert.equal(splitWanted({ ...want, viewMode: "git" }), false);
});
