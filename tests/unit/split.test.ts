import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SPLIT_DEFAULT,
  SPLIT_MIN_CHAT,
  SPLIT_MIN_TERM,
  SPLIT_STEP,
  chatWidth,
  edgeRatio,
  parseSplit,
  ratioFor,
  splitFits,
  splitMode,
  splitOffered,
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

test("splitFits: both minimums, nothing less", () => {
  assert.equal(SPLIT_MIN_CHAT + SPLIT_MIN_TERM, 720);
  assert.equal(splitFits(719), false);
  assert.equal(splitFits(720), true);
  assert.equal(splitFits(1600), true);
});

test("chatWidth: the ratio, clamped so each side keeps its minimum", () => {
  assert.equal(chatWidth(1200, SPLIT_DEFAULT), 648);
  // At 1280 with sidebar and dock the pane is about 756: terminal keeps 400
  assert.equal(chatWidth(756, SPLIT_DEFAULT), 356);
  assert.equal(chatWidth(1200, 0.05), SPLIT_MIN_CHAT);
  assert.equal(chatWidth(1200, 0.99), 1200 - SPLIT_MIN_TERM);
  // Too narrow: the chat minimum wins (the pane falls back before this)
  assert.equal(chatWidth(500, 0.5), SPLIT_MIN_CHAT);
});

test("ratioFor and stepRatio: a drag or a key press lands inside the limits", () => {
  assert.equal(ratioFor(1000, 500), 0.5);
  assert.equal(ratioFor(1000, 100), SPLIT_MIN_CHAT / 1000);
  assert.equal(ratioFor(1000, 990), (1000 - SPLIT_MIN_TERM) / 1000);
  assert.equal(ratioFor(0, 10), SPLIT_DEFAULT);
  const r = ratioFor(1000, 500);
  assert.equal(chatWidth(1000, stepRatio(r, 1000, 1)), 500 + SPLIT_STEP);
  assert.equal(chatWidth(1000, stepRatio(r, 1000, -1)), 500 - SPLIT_STEP);
  assert.equal(
    stepRatio(edgeRatio(1000, "min"), 1000, -1),
    edgeRatio(1000, "min")
  );
  assert.equal(chatWidth(1000, edgeRatio(1000, "max")), 600);
});

test("parseSplit: tolerant, defaults for anything odd", () => {
  assert.deepEqual(parseSplit(null), { on: false, ratio: SPLIT_DEFAULT });
  assert.deepEqual(parseSplit("{bad"), { on: false, ratio: SPLIT_DEFAULT });
  assert.deepEqual(parseSplit("null"), { on: false, ratio: SPLIT_DEFAULT });
  assert.deepEqual(parseSplit('{"on":true,"ratio":0.6}'), {
    on: true,
    ratio: 0.6,
  });
  assert.deepEqual(parseSplit('{"on":"yes","ratio":0.95}'), {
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
  assert.equal(splitMode({ ...base, width: 719 }), "off");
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
