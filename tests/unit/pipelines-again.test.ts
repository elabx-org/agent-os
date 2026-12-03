/** Carried steps, "run again from a step", and which copy a step gets (lib/pipelines/rules.ts) */

import test from "node:test";
import assert from "node:assert/strict";
import {
  againFromIndex,
  nextMove,
  outcomeOf,
  pipelineWhere,
  spaceAskMode,
  spaceModeFor,
} from "../../lib/pipelines/rules";
import type { Outcome } from "../../lib/pipelines/types";

const cmd = { reserved: false, keepGoing: false };

test("a carried step counts as passed for the runner", () => {
  assert.deepEqual(outcomeOf({ state: "carried", cmd_id: null }, null), {
    at: "carried",
  });
  const m = nextMove({
    steps: [cmd, cmd, cmd],
    outcomes: [{ at: "carried" }, { at: "carried" }, { at: "pending" }],
    stop: null,
    lastEndAt: 1000,
    now: 1000,
  });
  assert.deepEqual(m, { kind: "start", index: 2 });
  const done = nextMove({
    steps: [cmd, cmd],
    outcomes: [{ at: "carried" }, { at: "passed" }],
    stop: null,
    lastEndAt: 1000,
    now: 1000,
  });
  assert.equal(done.kind, "finish");
  assert.equal(done.kind === "finish" && done.state, "passed");
});

const steps = (n: number, reserved: number[] = []) =>
  Array.from({ length: n }, (_, i) => ({ reserved: reserved.includes(i) }));

test("againFromIndex: a failed run starts again from the step it failed at", () => {
  assert.equal(
    againFromIndex({
      state: "failed",
      failedStep: 1,
      steps: steps(3),
      outcomes: [],
    }),
    1
  );
  // keepGoing: the first failure is where it failed
  assert.equal(
    againFromIndex({
      state: "failed",
      failedStep: 0,
      steps: steps(3),
      outcomes: [
        { at: "failed", reason: "exit" },
        { at: "passed" },
        { at: "failed", reason: "exit" },
      ],
    }),
    0
  );
  // A wrong or reserved index: none
  for (const failedStep of [null, -1, 7, 1.5]) {
    assert.equal(
      againFromIndex({
        state: "failed",
        failedStep,
        steps: steps(3),
        outcomes: [],
      }),
      null
    );
  }
  assert.equal(
    againFromIndex({
      state: "failed",
      failedStep: 1,
      steps: steps(3, [1]),
      outcomes: [],
    }),
    null
  );
});

test("againFromIndex: a stopped run starts again from the first unfinished command step", () => {
  const mid: Outcome[] = [
    { at: "passed" },
    { at: "stopped", reason: "cancelled" },
    { at: "stopped", reason: "cancelled" },
  ];
  assert.equal(
    againFromIndex({
      state: "cancelled",
      failedStep: null,
      steps: steps(3),
      outcomes: mid,
    }),
    1
  );
  // Between steps: the next one not passed
  assert.equal(
    againFromIndex({
      state: "cancelled",
      failedStep: null,
      steps: steps(4, [2]),
      outcomes: [
        { at: "carried" },
        { at: "passed" },
        { at: "reserved" },
        { at: "pending" },
      ],
    }),
    3
  );
  assert.equal(
    againFromIndex({
      state: "passed",
      failedStep: null,
      steps: steps(2),
      outcomes: [{ at: "passed" }, { at: "passed" }],
    }),
    null
  );
  assert.equal(
    againFromIndex({
      state: "running",
      failedStep: null,
      steps: steps(2),
      outcomes: [],
    }),
    null
  );
});

test("spaceAskMode: the first command step makes, later ones use, a run again from adopts", () => {
  const reserved = [false, false, false];
  assert.equal(
    spaceAskMode({ idx: 0, fromStep: null, againOf: null, reserved }),
    "make"
  );
  assert.equal(
    spaceAskMode({ idx: 2, fromStep: null, againOf: null, reserved }),
    "use"
  );
  // Run again from the start: a fresh copy
  assert.equal(
    spaceAskMode({
      idx: 0,
      fromStep: null,
      againOf: "pl_aaaaaaaaaaaa",
      reserved,
    }),
    "make"
  );
  assert.equal(
    spaceAskMode({ idx: 1, fromStep: 1, againOf: "pl_aaaaaaaaaaaa", reserved }),
    "adopt"
  );
  assert.equal(
    spaceAskMode({ idx: 2, fromStep: 1, againOf: "pl_aaaaaaaaaaaa", reserved }),
    "use"
  );
  // A leading reserved step: the first command step makes
  assert.equal(
    spaceAskMode({
      idx: 1,
      fromStep: null,
      againOf: null,
      reserved: [true, false, false],
    }),
    "make"
  );
  assert.equal(
    spaceAskMode({
      idx: 2,
      fromStep: 1,
      againOf: "pl_aaaaaaaaaaaa",
      reserved: [false, true, false],
    }),
    "adopt"
  );
});

test("spaceModeFor: this server and a machine that names the capability share; others don't", () => {
  assert.equal(spaceModeFor({ machineId: "hub", hasCap: false }), "shared");
  assert.equal(
    spaceModeFor({ machineId: "m_0123456789ab", hasCap: true }),
    "shared"
  );
  assert.equal(
    spaceModeFor({ machineId: "m_0123456789ab", hasCap: false }),
    "fresh"
  );
  assert.equal(
    spaceModeFor({ machineId: "m_0123456789ab", hasCap: null }),
    "fresh"
  );
  assert.equal(
    spaceModeFor({ machineId: "m_0123456789ab", hasCap: undefined }),
    "fresh"
  );
});

test("pipelineWhere: a step that sends no code is starting, not sending code", () => {
  const where = (sendsCode: boolean | undefined) =>
    pipelineWhere({
      state: "running",
      endReason: null,
      machineId: "m_0123456789ab",
      machineName: "Mac Studio",
      steps: [
        {
          name: "Build",
          row: "started",
          command: { state: "sending", stage: "send" },
          sendsCode,
        },
      ],
      failedStep: null,
    });
  assert.equal(where(false), "Starting Build on Mac Studio");
  assert.equal(where(true), "Sending the code to Mac Studio for Build");
  assert.equal(where(undefined), "Sending the code to Mac Studio for Build");
});
