/**
 * The rules of saved pipelines (lib/pipelines/rules.ts): the runner's next
 * move with an injected clock, a step's outcome, who may start which
 * version, a file's approval, and the words.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  approvalState,
  mayChatStart,
  nextMove,
  outcomeOf,
  pipelineWhere,
  RESERVED_LINE,
  stepLine,
  type WhereStep,
} from "../../lib/pipelines/rules";
import type { Outcome } from "../../lib/pipelines/types";
import type { JobState } from "../../lib/jobs/types";

const cmd = (keepGoing = false) => ({ reserved: false, keepGoing });
const res = { reserved: true, keepGoing: false };
const P: Outcome = { at: "pending" };
const G: Outcome = { at: "going" };
const OK: Outcome = { at: "passed" };
const R: Outcome = { at: "reserved" };
const fail = (
  reason: Extract<Outcome, { at: "failed" }>["reason"]
): Outcome => ({
  at: "failed",
  reason,
});
const stopped = (
  reason: Extract<Outcome, { at: "stopped" }>["reason"]
): Outcome => ({ at: "stopped", reason });

const move = (
  steps: { reserved: boolean; keepGoing: boolean }[],
  outcomes: Outcome[],
  extra: Partial<Parameters<typeof nextMove>[0]> = {}
) =>
  nextMove({
    steps,
    outcomes,
    stop: null,
    lastEndAt: 1000,
    now: 2000,
    ...extra,
  });

test("all passing: start each in turn, then passed", () => {
  const s = [cmd(), cmd(), cmd()];
  assert.deepEqual(move(s, [P, P, P]), { kind: "start", index: 0 });
  assert.deepEqual(move(s, [G, P, P]), { kind: "wait" });
  assert.deepEqual(move(s, [OK, P, P]), { kind: "start", index: 1 });
  assert.deepEqual(move(s, [OK, OK, P]), { kind: "start", index: 2 });
  assert.deepEqual(move(s, [OK, OK, OK]), {
    kind: "finish",
    state: "passed",
    endReason: "passed",
    failedAt: null,
  });
});

test("a failure without keep going stops the pipeline at that step", () => {
  const s = [cmd(), cmd(), cmd()];
  assert.deepEqual(move(s, [OK, fail("exit"), P]), {
    kind: "finish",
    state: "failed",
    endReason: "step_failed",
    failedAt: 1,
  });
});

test("keep going covers an exit and a time limit, then the run is failed at the first", () => {
  for (const reason of ["exit", "timeout"] as const) {
    const s = [cmd(), cmd(true), cmd()];
    assert.deepEqual(move(s, [OK, fail(reason), P]), {
      kind: "start",
      index: 2,
    });
    assert.deepEqual(move(s, [OK, fail(reason), OK]), {
      kind: "finish",
      state: "failed",
      endReason: "step_failed",
      failedAt: 1,
    });
  }
  // Two failures: the first is named
  const s = [cmd(true), cmd()];
  assert.deepEqual(move(s, [fail("exit"), fail("exit")]), {
    kind: "finish",
    state: "failed",
    endReason: "step_failed",
    failedAt: 0,
  });
});

test("keep going doesn't cover a signal, a lost run, an error or a refusal", () => {
  for (const reason of ["signal", "lost", "error", "refused"] as const) {
    const s = [cmd(true), cmd()];
    assert.deepEqual(
      move(s, [fail(reason), P]),
      {
        kind: "finish",
        state: "failed",
        endReason: "step_failed",
        failedAt: 0,
      },
      reason
    );
  }
});

test("a step stopped by the switch, by Runs or by a cancel", () => {
  for (const reason of ["switch_off", "runs_off", "cancelled"] as const) {
    assert.deepEqual(move([cmd(), cmd()], [stopped(reason), P]), {
      kind: "finish",
      state: "cancelled",
      endReason: reason,
      failedAt: null,
    });
  }
});

test("a stop asked for, with a step going and with none", () => {
  assert.deepEqual(move([cmd(), cmd()], [OK, G], { stop: "cancelled" }), {
    kind: "stop",
    index: 1,
    reason: "cancelled",
  });
  assert.deepEqual(move([cmd(), cmd()], [OK, P], { stop: "cancelled" }), {
    kind: "stop",
    index: null,
    reason: "cancelled",
  });
  assert.deepEqual(move([cmd()], [G], { stop: "pipelines_off" }), {
    kind: "stop",
    index: 0,
    reason: "pipelines_off",
  });
  assert.deepEqual(move([cmd()], [G], { stop: "runs_off" }).kind, "stop");
});

test("a step starts only within ten minutes of the last end", () => {
  const s = [cmd(), cmd()];
  assert.deepEqual(move(s, [OK, P], { lastEndAt: 0, now: 600_001 }), {
    kind: "finish",
    state: "cancelled",
    endReason: "lost",
    failedAt: null,
  });
  assert.deepEqual(move(s, [OK, P], { lastEndAt: 0, now: 599_999 }), {
    kind: "start",
    index: 1,
  });
  assert.deepEqual(move(s, [OK, P], { lastEndAt: 0, now: 600_000 }), {
    kind: "start",
    index: 1,
  });
  // A going step is waited on whatever the clock
  assert.deepEqual(move(s, [G, P], { lastEndAt: 0, now: 1e12 }), {
    kind: "wait",
  });
});

test("reserved steps are passed over, at the start and at the end", () => {
  assert.deepEqual(move([res, cmd(), res], [R, P, R]), {
    kind: "start",
    index: 1,
  });
  assert.deepEqual(move([res, cmd(), res], [R, OK, R]).kind, "finish");
  assert.deepEqual(move([res, cmd(), res], [R, OK, R]), {
    kind: "finish",
    state: "passed",
    endReason: "passed",
    failedAt: null,
  });
  // A reserved step is never started, whatever its outcome says
  assert.deepEqual(move([res, cmd()], [P, P]), { kind: "start", index: 1 });
});

test("a step's outcome from its row and its command run", () => {
  const started = { state: "started" as const, cmd_id: "cmd_000000000001" };
  assert.deepEqual(
    outcomeOf({ state: "refused", cmd_id: null }, null),
    fail("refused")
  );
  assert.deepEqual(outcomeOf({ state: "waiting", cmd_id: null }, null), P);
  assert.deepEqual(outcomeOf({ state: "reserved", cmd_id: null }, null), R);
  assert.deepEqual(
    outcomeOf({ state: "not_run", cmd_id: null }, null),
    stopped("cancelled")
  );
  // Its command run is gone: lost, never pending (or it would start again)
  assert.deepEqual(outcomeOf(started, null), fail("lost"));
  assert.deepEqual(
    outcomeOf({ state: "started", cmd_id: null }, null),
    fail("lost")
  );
  const of = (state: JobState, endReason: string | null = null) =>
    outcomeOf(started, { state, endReason: endReason as never });
  for (const s of ["queued", "sending", "running", "waiting"] as const)
    assert.deepEqual(of(s), G, s);
  assert.deepEqual(of("done", "exit"), OK);
  for (const r of ["exit", "timeout", "signal", "lost", "error"])
    assert.deepEqual(of("failed", r), fail(r as never), r);
  assert.deepEqual(of("failed", null), fail("error"));
  assert.deepEqual(of("failed", "weird"), fail("error"));
  assert.deepEqual(of("stopped", "switch_off"), stopped("switch_off"));
  assert.deepEqual(of("stopped", "runs_off"), stopped("runs_off"));
  assert.deepEqual(of("stopped", "cancelled"), stopped("cancelled"));
  assert.deepEqual(of("stopped", "anything"), stopped("cancelled"));
  assert.deepEqual(of("stopped", null), stopped("cancelled"));
});

test("a chat may start an approved version or one it saved itself", () => {
  assert.equal(
    mayChatStart({ approved: true, writers: [], session: "s1" }),
    "approved"
  );
  assert.equal(
    mayChatStart({ approved: true, writers: ["s1"], session: "s1" }),
    "approved"
  );
  assert.equal(
    mayChatStart({ approved: false, writers: ["s1"], session: "s1" }),
    "own"
  );
  // Another chat's own save is not this chat's
  assert.equal(
    mayChatStart({ approved: false, writers: ["s2"], session: "s1" }),
    null
  );
  assert.equal(
    mayChatStart({ approved: false, writers: [], session: "s1" }),
    null
  );
  assert.equal(
    mayChatStart({ approved: false, writers: [""], session: "" }),
    null
  );
});

test("a file's approval state", () => {
  const a = (approved: boolean, earlierApproved: boolean, chatWrote: boolean) =>
    approvalState({ approved, earlierApproved, chatWrote });
  assert.equal(a(true, true, true), "approved");
  assert.equal(a(false, true, true), "changed");
  assert.equal(a(false, false, true), "chat");
  assert.equal(a(false, false, false), "new");
});

const step = (
  name: string,
  row: WhereStep["row"],
  state?: JobState,
  stage: WhereStep["command"] extends infer C
    ? C extends { stage: infer S }
      ? S
      : never
    : never = null
): WhereStep => ({
  name,
  row,
  command: state ? { state, stage } : null,
});

test("where a pipeline run stands, in words", () => {
  const base = {
    machineId: "m_00000000000a",
    machineName: "Mac Studio",
    failedStep: null,
    endReason: null,
  };
  const live = (steps: WhereStep[], machineId = base.machineId) =>
    pipelineWhere({ ...base, machineId, state: "running", steps });
  assert.equal(
    live([step("Build", "waiting")]),
    "Waiting its turn on Mac Studio"
  );
  assert.equal(
    live([step("Build", "started", "queued")]),
    "Waiting its turn on Mac Studio"
  );
  assert.equal(
    live([step("Build", "started", "sending", "send")]),
    "Sending the code to Mac Studio for Build"
  );
  assert.equal(
    live([step("Build", "started", "sending", "send")], "hub"),
    "Getting the code ready for Build"
  );
  assert.equal(
    live([
      step("Build", "started", "done"),
      step("Tests", "started", "running", "run"),
    ]),
    "Running Tests on Mac Studio"
  );
  const over = (
    state: "passed" | "failed" | "cancelled",
    endReason: string,
    steps: WhereStep[] = [],
    failedStep: number | null = null
  ) =>
    pipelineWhere({
      ...base,
      state,
      endReason: endReason as never,
      steps,
      failedStep,
    });
  assert.equal(over("passed", "passed"), "Passed");
  assert.equal(
    over(
      "failed",
      "step_failed",
      [step("Build", "started", "done"), step("Tests", "started", "failed")],
      1
    ),
    "Failed at Tests"
  );
  assert.equal(
    over("cancelled", "cancelled", [
      step("Build", "started", "stopped"),
      step("Tests", "not_run"),
    ]),
    "Cancelled at Build"
  );
  assert.equal(
    over("cancelled", "cancelled", [step("A", "not_run")]),
    "Cancelled"
  );
  assert.equal(
    over("cancelled", "switch_off"),
    "Cancelled: commands were turned off for Mac Studio"
  );
  assert.equal(over("cancelled", "runs_off"), "Cancelled: Runs was turned off");
  assert.equal(
    over("cancelled", "pipelines_off"),
    "Cancelled: Pipelines was turned off"
  );
  assert.equal(over("cancelled", "lost"), "AgentOS stopped following it");
});

test("the lines of steps that have no command run", () => {
  const names = ["Build", "Tests", "Lint"];
  const line = (
    row: WhereStep["row"],
    index: number,
    runState: "running" | "failed" | "cancelled" = "running",
    failedStep: number | null = null,
    error: string | null = null
  ) => stepLine({ row, index, names, error, runState, failedStep });
  assert.equal(line("waiting", 0), "Runs first.");
  assert.equal(line("waiting", 2), "Runs after Tests.");
  assert.equal(line("reserved", 1), RESERVED_LINE);
  assert.equal(
    line("not_run", 2, "failed", 1),
    "Didn't run because Tests failed."
  );
  assert.equal(
    line("not_run", 2, "cancelled"),
    "Didn't run because the run was cancelled."
  );
  assert.equal(
    line("refused", 1, "failed", 1, "Mac Studio is off."),
    "Mac Studio is off."
  );
  assert.equal(line("started", 1), null);
});
