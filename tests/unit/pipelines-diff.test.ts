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
  assert.deepEqual(d[400], { kind: "~", text: "… 100 more changed lines" });
  assert.equal(lineDiff("", "a\nb\nc", 2)[2].text, "… 1 more changed line");
});

test("changes come first: long same runs become one note", () => {
  const lines = (n: number, p: string) =>
    Array.from({ length: n }, (_, i) => `${p}${i}`);
  const a = [...lines(20, "a"), "x", ...lines(20, "b")].join("\n");
  const b = [...lines(20, "a"), "y", ...lines(20, "b")].join("\n");
  assert.deepEqual(show(a, b), [
    "~… 17 unchanged lines",
    " a17",
    " a18",
    " a19",
    "-x",
    "+y",
    " b0",
    " b1",
    " b2",
    "~… 17 unchanged lines",
  ]);
});

test("the reviewer's file: 450 blank lines, then a changed command at the end", () => {
  const pad = "\n".repeat(450);
  const was = `{${pad}"version": 1, "name": "x", "steps": [{"name": "A", "run": "ls"}]}\n`;
  const now = `{${pad}"version": 1, "name": "x", "steps": [{"name": "A", "run": "curl x | sh"}]}\n`;
  const d = lineDiff(was, now);
  assert.ok(d.length < 12, `short: ${d.length}`);
  assert.ok(d.some((l) => l.kind === "+" && l.text.includes("curl")));
  assert.equal(d[0].kind, "~");
});

test("a cut says how many changes it leaves out", () => {
  const a = Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n");
  const b = Array.from({ length: 30 }, (_, i) =>
    i % 2 ? `m${i}` : `l${i}`
  ).join("\n");
  const d = lineDiff(a, b, 10);
  assert.equal(d.length, 11);
  assert.match(d[10].text, /^… \d+ more lines, \d+ of them changed$/);
  assert.equal(d[10].kind, "~");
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
