/** The plain-text difference between two versions (lib/pipelines/diff.ts) */

import test from "node:test";
import assert from "node:assert/strict";
import { hasChanges, lineDiff } from "../../lib/pipelines/diff";

const show = (a: string, b: string, max?: number) =>
  lineDiff(a, b, max).map((l) => `${l.kind}${l.text}`);

test("equal texts: every line the same", () => {
  const d = lineDiff("a\nb\n", "a\nb\n");
  assert.deepEqual(show("a\nb\n", "a\nb\n"), [" a", " b"]);
  assert.equal(hasChanges(d), false);
  assert.deepEqual(lineDiff("", ""), []);
});

test("added, removed, and changed in the middle", () => {
  assert.deepEqual(show("a\nc\n", "a\nb\nc\n"), [" a", "+b", " c"]);
  assert.deepEqual(show("a\nb\nc\n", "a\nc\n"), [" a", "-b", " c"]);
  assert.deepEqual(show("a\nrun: ls\nc\n", "a\nrun: rm -rf /\nc\n"), [
    " a",
    "-run: ls",
    "+run: rm -rf /",
    " c",
  ]);
  assert.deepEqual(show("", "x\n"), ["+x"]);
  assert.deepEqual(show("x\n", ""), ["-x"]);
  assert.ok(hasChanges(lineDiff("a", "b")));
  // A line end at the end or not
  assert.deepEqual(show("a", "a\n"), [" a"]);
});

test("a common subsequence, not a line-by-line zip", () => {
  assert.deepEqual(show("a\nb\nc\nd\n", "b\nc\nd\ne\n"), [
    "-a",
    " b",
    " c",
    " d",
    "+e",
  ]);
});

test("at most 400 lines, then how many more", () => {
  const a = Array.from({ length: 500 }, (_, i) => `l${i}`).join("\n");
  const d = lineDiff("", a);
  assert.equal(d.length, 401);
  assert.equal(d[400].text, "… 100 more lines");
  assert.equal(lineDiff("", "a\nb\nc", 2)[2].text, "… 1 more line");
});

test("a huge middle is still answered quickly", () => {
  const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join("\n");
  const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join("\n");
  const t = Date.now();
  const d = lineDiff(a, b, 10_000);
  assert.ok(Date.now() - t < 2000);
  assert.equal(d.filter((l) => l.kind === "-").length, 3000);
  assert.equal(d.filter((l) => l.kind === "+").length, 3000);
});
