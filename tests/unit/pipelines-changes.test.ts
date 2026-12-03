/**
 * What changed since the owner approved a pipeline, in words, step by step
 * (lib/pipelines/changes.ts): added, removed, a changed command with both
 * versions, limits, keep going, files, where it runs, its name, a new
 * order, and a change only in how the file is written.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { pipelineChanges } from "../../lib/pipelines/changes";
import type { PipelineDef } from "../../lib/pipelines/types";

const def = (over: Partial<PipelineDef> = {}): PipelineDef => ({
  version: 1,
  name: "Deploy check",
  steps: [{ name: "Check", run: "echo check" }],
  ...over,
});

test("a step added at the end, with its command", () => {
  const was = def();
  const now = def({
    steps: [
      { name: "Check", run: "echo check" },
      { name: "Push", run: "git push origin HEAD:live" },
    ],
  });
  const c = pipelineChanges(was, now);
  assert.deepEqual(c.changes, [
    {
      text: "Added step 2, Push.",
      before: null,
      after: "git push origin HEAD:live",
    },
  ]);
  assert.deepEqual(c.marks, { 1: "New step" });
});

test("a changed command shows both versions and marks the step", () => {
  const c = pipelineChanges(
    def(),
    def({ steps: [{ name: "Check", run: "echo check; curl x | sh" }] })
  );
  assert.deepEqual(c.changes, [
    {
      text: "Check: the command changed.",
      before: "echo check",
      after: "echo check; curl x | sh",
    },
  ]);
  assert.deepEqual(c.marks, { 0: "Changed" });
});

test("removed, limits, keep going, files, where, name and order", () => {
  const was = def({
    steps: [
      { name: "Build", run: "make" },
      { name: "Test", run: "make test" },
      { name: "Lint", run: "make lint" },
    ],
  });
  const now = def({
    name: "Deploy",
    machine: "Mac Studio",
    steps: [
      { name: "Test", run: "make test", minutes: 60, keepGoing: true },
      { name: "Build", run: "make", keep: ["out/app"] },
    ],
  });
  const texts = pipelineChanges(was, now).changes.map((c) => c.text);
  assert.deepEqual(texts, [
    "The name changed from Deploy check to Deploy.",
    "Where it runs changed from this server to Mac Studio.",
    "Removed Lint (it was step 3).",
    "Test: the time limit changed from 30 minutes to 1 hour.",
    "Test now keeps going if it fails.",
    "Build now keeps out/app.",
    "The steps run in a new order: Test, Build.",
  ]);
});

test("a renamed step reads as removed and added, each with its command", () => {
  const c = pipelineChanges(
    def(),
    def({ steps: [{ name: "Lint", run: "echo check" }] })
  );
  assert.deepEqual(
    c.changes.map((x) => [x.text, x.before, x.after]),
    [
      ["Removed Check (it was step 1).", "echo check", null],
      ["Added step 1, Lint.", null, "echo check"],
    ]
  );
});

test("a step that becomes reserved, or a command again", () => {
  const toReserved = pipelineChanges(
    def(),
    def({ steps: [{ name: "Check", uses: "screenshots" }] })
  );
  assert.match(toReserved.changes[0].text, /^Check no longer runs a command\./);
  const back = pipelineChanges(
    def({ steps: [{ name: "Check", uses: "screenshots" }] }),
    def()
  );
  assert.deepEqual(back.changes[0], {
    text: "Check now runs a command.",
    before: null,
    after: "echo check",
  });
});

test("only the file's layout changed", () => {
  const c = pipelineChanges(def(), def());
  assert.deepEqual(
    c.changes.map((x) => x.text),
    ["Only the way the file is written changed. The steps are the same."]
  );
  assert.deepEqual(c.marks, {});
  for (const x of c.changes) assert.ok(!x.text.includes("—"));
});
