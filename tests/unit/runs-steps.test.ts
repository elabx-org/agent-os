/**
 * The run page's step model (lib/runs/steps.ts): every kind of run in every
 * state, older rows that don't say as much, and the where-it-stands words
 * the list, the page and the chat's run card share.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  commandGraph,
  flatSteps,
  jobGraph,
  singleGraph,
  stageOf,
  stepDuration,
  stepStateWord,
  workflowGraph,
  type CommandStepInput,
  type JobStepInput,
  type WorkflowAgentDetail,
  type WorkflowDetail,
} from "../../lib/runs/steps";

const NOW = 10_000_000;

const cmd = (over: Partial<CommandStepInput> = {}): CommandStepInput => ({
  id: "cmd_0123456789ab",
  title: "Unit tests",
  state: "queued",
  endReason: null,
  exitCode: null,
  error: null,
  step: null,
  machineId: "m_00000000000a",
  machineName: "Mac Studio",
  offline: false,
  ahead: 0,
  createdAt: 1_000,
  sentAt: null,
  setupAt: null,
  startedAt: null,
  endedAt: null,
  endStage: null,
  code: null,
  limitMs: 30 * 60_000,
  ...over,
});

const states = (g: ReturnType<typeof commandGraph>) =>
  flatSteps(g).map((s) => `${s.id}=${s.state}`);

test("a command waiting its turn", () => {
  const g = commandGraph(cmd({ ahead: 1 }), NOW);
  assert.deepEqual(states(g), [
    "queue=going",
    "send=waiting",
    "setup=waiting",
    "cmd:cmd_0123456789ab=waiting",
  ]);
  assert.equal(g.where, "Waiting its turn on Mac Studio");
  assert.equal(g.current, "queue");
  assert.match(flatSteps(g)[0].line!, /It starts when a run there ends/);
  assert.equal(g.total, 4);
  assert.equal(g.done, 0);
  const off = commandGraph(cmd({ offline: true }), NOW);
  assert.equal(off.where, "Waiting for Mac Studio to come back online");
});

test("a command being sent, then set up, then running", () => {
  const sending = commandGraph(
    cmd({
      state: "sending",
      sentAt: 2_000,
      step: "Copying the code to Mac Studio",
    }),
    NOW
  );
  assert.deepEqual(states(sending).slice(0, 3), [
    "queue=passed",
    "send=going",
    "setup=waiting",
  ]);
  assert.equal(sending.where, "Sending the code to Mac Studio");
  const queue = flatSteps(sending)[0];
  assert.equal(stepDuration(queue, NOW), 1_000);
  assert.equal(flatSteps(sending)[1].line, "Copying the code to Mac Studio");

  const setup = commandGraph(
    cmd({
      state: "sending",
      sentAt: 2_000,
      setupAt: 5_000,
      step: "Setting up on Mac Studio",
      code: { head: "3f9c2ab0000", unsaved: 2, skipped: 0 },
    }),
    NOW
  );
  assert.equal(setup.where, "Setting up on Mac Studio");
  assert.equal(flatSteps(setup)[1].line, "Commit 3f9c2ab with 2 unsaved files");
  assert.equal(flatSteps(setup)[2].state, "going");
  assert.equal(flatSteps(setup)[2].name, "Set up on Mac Studio");
  assert.equal(stepDuration(flatSteps(setup)[1], NOW), 3_000);

  const running = commandGraph(
    cmd({ state: "running", sentAt: 2_000, setupAt: 5_000, startedAt: 9_000 }),
    NOW
  );
  assert.equal(running.where, "Running on Mac Studio");
  assert.equal(running.current, "cmd:cmd_0123456789ab");
  assert.equal(running.done, 3);
  const run = flatSteps(running)[3];
  assert.equal(run.endedAt, null);
  assert.equal(stepDuration(run, NOW), NOW - 9_000);
  assert.equal(
    commandGraph(
      cmd({ state: "running", startedAt: 9_000, sentAt: 2_000, offline: true }),
      NOW
    ).where,
    "Running on Mac Studio, which went offline"
  );
});

test("a run on this server names its stages for here", () => {
  const g = commandGraph(
    cmd({
      machineId: "hub",
      machineName: "homeserver",
      state: "sending",
      sentAt: 2_000,
      step: "Getting the code ready",
    }),
    NOW
  );
  assert.equal(g.where, "Getting the code ready");
  assert.equal(flatSteps(g)[1].name, "Get the code ready");
  assert.equal(flatSteps(g)[2].name, "Set up the copy");
  const setting = cmd({
    machineId: "hub",
    machineName: "homeserver",
    state: "sending",
    sentAt: 2_000,
    step: "Setting up its folder",
  });
  assert.equal(stageOf(setting), "setup");
  assert.equal(commandGraph(setting, NOW).where, "Setting up the copy");
});

test("a command that passed, failed, timed out, was stopped from outside or lost", () => {
  const ran = {
    sentAt: 2_000,
    setupAt: 5_000,
    startedAt: 9_000,
    endedAt: 57_000,
    endStage: "run" as const,
  };
  const passed = commandGraph(
    cmd({ ...ran, state: "done", endReason: "exit", exitCode: 0 }),
    NOW
  );
  assert.equal(passed.where, "Passed");
  assert.equal(passed.done, 4);
  assert.equal(stepDuration(flatSteps(passed)[3], NOW), 48_000);

  const failed = commandGraph(
    cmd({ ...ran, state: "failed", endReason: "exit", exitCode: 1 }),
    NOW
  );
  assert.equal(failed.where, "Failed at Unit tests");
  assert.equal(failed.current, "cmd:cmd_0123456789ab");
  assert.equal(flatSteps(failed)[3].line, "Exited with code 1 after 48s");

  for (const [reason, words] of [
    ["timeout", "Timed out at Unit tests"],
    ["signal", "Stopped from outside AgentOS"],
    ["lost", "AgentOS lost track of it"],
  ] as const) {
    assert.equal(
      commandGraph(cmd({ ...ran, state: "failed", endReason: reason }), NOW)
        .where,
      words
    );
  }
});

test("a command that ended before it ran says at which stage", () => {
  const atSend = commandGraph(
    cmd({
      state: "failed",
      sentAt: 2_000,
      endedAt: 3_000,
      endStage: "send",
      endReason: "error",
      error: "That chat or project's folder is gone.",
    }),
    NOW
  );
  assert.deepEqual(states(atSend), [
    "queue=passed",
    "send=failed",
    "setup=skipped",
    "cmd:cmd_0123456789ab=skipped",
  ]);
  assert.equal(atSend.where, "Failed at Send the code");
  assert.equal(atSend.current, "send");
  assert.equal(
    flatSteps(atSend)[1].line,
    "That chat or project's folder is gone."
  );
  assert.equal(stepDuration(flatSteps(atSend)[1], NOW), 1_000);

  const offline = commandGraph(
    cmd({
      state: "failed",
      endedAt: 3_700_000,
      endStage: "queue",
      error: "Mac Studio stayed off for an hour. Nothing ran.",
    }),
    NOW
  );
  assert.equal(offline.where, "Failed at Wait its turn");
  assert.equal(flatSteps(offline)[0].state, "failed");
});

test("a command cancelled: in the queue, while running, by the switch", () => {
  const queued = commandGraph(
    cmd({
      state: "stopped",
      endReason: "cancelled",
      endedAt: 2_000,
      endStage: "queue",
    }),
    NOW
  );
  assert.equal(queued.where, "Cancelled before it started");
  assert.equal(flatSteps(queued)[0].state, "cancelled");
  assert.equal(flatSteps(queued)[3].state, "skipped");

  const running = commandGraph(
    cmd({
      state: "stopped",
      endReason: "cancelled",
      sentAt: 2_000,
      setupAt: 3_000,
      startedAt: 4_000,
      endedAt: 9_000,
      endStage: "run",
    }),
    NOW
  );
  assert.equal(running.where, "Cancelled at Unit tests");
  assert.equal(flatSteps(running)[3].state, "cancelled");

  const off = commandGraph(
    cmd({
      state: "stopped",
      endReason: "switch_off",
      endedAt: 2_000,
      endStage: "queue",
    }),
    NOW
  );
  assert.equal(off.where, "Cancelled: commands were turned off for Mac Studio");
  // Labs' Runs turned off: the machine's switch is never blamed
  const runsOff = commandGraph(
    cmd({
      state: "stopped",
      endReason: "runs_off",
      startedAt: 1_000,
      endedAt: 2_000,
      endStage: "run",
    }),
    NOW
  );
  assert.equal(runsOff.where, "Cancelled: Runs was turned off");
});

test("an older row: one Get ready step when it ended before running, no stage times when it ran", () => {
  const before = commandGraph(
    cmd({ state: "failed", endedAt: 5_000, error: "It couldn't be sent" }),
    NOW
  );
  assert.deepEqual(states(before), [
    "ready=failed",
    "cmd:cmd_0123456789ab=skipped",
  ]);
  assert.equal(before.where, "Failed before it started");
  assert.equal(flatSteps(before)[0].line, "It couldn't be sent");

  const ran = commandGraph(
    cmd({
      state: "done",
      endReason: "exit",
      exitCode: 0,
      startedAt: 9_000,
      endedAt: 12_000,
    }),
    NOW
  );
  const steps = flatSteps(ran);
  assert.deepEqual(
    steps.map((s) => s.state),
    ["passed", "passed", "passed", "passed"]
  );
  for (const s of steps.slice(0, 3)) assert.equal(stepDuration(s, NOW), null);
  assert.equal(stepDuration(steps[3], NOW), 3_000);
});

const job = (over: Partial<JobStepInput> = {}): JobStepInput => ({
  id: "job_0123456789ab",
  title: "Build the app",
  state: "queued",
  step: null,
  question: null,
  jobSession: null,
  result: null,
  changed: null,
  patch: null,
  error: null,
  machineName: "Mac Studio",
  createdAt: 1_000,
  startedAt: null,
  endedAt: null,
  ahead: 0,
  sentAt: null,
  ...over,
});

test("a job: queued, sending, working, waiting on a question, done", () => {
  assert.equal(jobGraph(job(), NOW).where, "Waiting its turn on Mac Studio");
  const sending = jobGraph(
    job({
      state: "sending",
      sentAt: 2_000,
      startedAt: 2_000,
      step: "Copying the code to Mac Studio",
    }),
    NOW
  );
  assert.equal(sending.where, "Sending the code to Mac Studio");
  assert.equal(flatSteps(sending)[1].state, "going");

  const working = jobGraph(
    job({
      state: "running",
      sentAt: 2_000,
      startedAt: 6_000,
      step: "Editing files",
    }),
    NOW
  );
  assert.equal(working.where, "Working on Mac Studio");
  assert.equal(stepDuration(flatSteps(working)[1], NOW), 4_000);
  assert.equal(flatSteps(working)[2].line, "Editing files");

  const waiting = jobGraph(
    job({
      state: "waiting",
      sentAt: 2_000,
      startedAt: 6_000,
      question: "Which scheme should I build?\nIt has two.",
    }),
    NOW
  );
  assert.equal(waiting.where, "Waiting for your answer on Mac Studio");
  assert.equal(waiting.current, "question");
  const q = flatSteps(waiting).find((s) => s.id === "question")!;
  assert.equal(q.line, "Which scheme should I build?");
  assert.equal(q.state, "going");

  const done = jobGraph(
    job({
      state: "done",
      sentAt: 2_000,
      startedAt: 6_000,
      endedAt: 66_000,
      result: "Built it.\nAll good.",
      changed: {
        files: [
          { path: "a.swift", added: 10, removed: 2 },
          { path: "b.swift", added: 2, removed: 2 },
        ],
        more: 1,
        tooBig: false,
      },
      patch: "/x.patch",
    }),
    NOW
  );
  assert.equal(done.where, "Done, 3 files changed");
  assert.equal(flatSteps(done)[2].line, "Built it.");
  const changes = flatSteps(done).find((s) => s.id === "changes")!;
  assert.equal(changes.line, "3 files changed, +12 −4. Ready to bring in");
  assert.equal(
    jobGraph(
      job({ state: "done", sentAt: 2_000, startedAt: 6_000, endedAt: 7_000 }),
      NOW
    ).where,
    "Done, nothing changed"
  );
  const tooBig = jobGraph(
    job({
      state: "done",
      sentAt: 2_000,
      startedAt: 6_000,
      endedAt: 7_000,
      changed: {
        files: [{ path: "a", added: 1, removed: 0 }],
        more: 0,
        tooBig: true,
      },
    }),
    NOW
  );
  assert.equal(
    flatSteps(tooBig).find((s) => s.id === "changes")!.state,
    "failed"
  );
});

test("a job that failed while sending, while working, or was cancelled", () => {
  const atSend = jobGraph(
    job({
      state: "failed",
      sentAt: 2_000,
      startedAt: 2_000,
      endedAt: 3_000,
      error: "No space",
    }),
    NOW
  );
  assert.equal(atSend.where, "Failed at Send the code");
  assert.equal(flatSteps(atSend)[2].state, "skipped");
  const atWork = jobGraph(
    job({
      state: "failed",
      sentAt: 2_000,
      startedAt: 6_000,
      endedAt: 9_000,
      error: "It stopped\nmore",
    }),
    NOW
  );
  assert.equal(atWork.where, "Failed at Do the task");
  assert.equal(flatSteps(atWork)[2].line, "It stopped");
  const changes = flatSteps(atWork).find((s) => s.id === "changes")!;
  assert.equal(changes.state, "skipped");
  assert.equal(
    jobGraph(job({ state: "stopped", endedAt: 2_000 }), NOW).where,
    "Cancelled"
  );
  // An older row: where it failed isn't known, so no send step and no times
  const old = jobGraph(
    job({ state: "failed", startedAt: 2_000, endedAt: 3_000, error: "x" }),
    NOW
  );
  assert.deepEqual(
    flatSteps(old).map((s) => s.id),
    ["queue", "ready", "changes"]
  );
  assert.equal(flatSteps(old)[1].name, "Send the code and do the task");
  assert.equal(flatSteps(old)[1].state, "failed");
  assert.equal(flatSteps(old)[1].line, "x");
  // Neither stage is blamed
  assert.equal(old.where, "Failed");
  assert.equal(stepDuration(flatSteps(old)[1], NOW), null);
});

const agent = (
  i: number,
  phase: string | null,
  over: Partial<WorkflowAgentDetail> = {}
): WorkflowAgentDetail => ({
  agentId: `a${i}`,
  label: `Agent ${i}`,
  phase,
  state: "passed",
  startedAt: 1_000 * i,
  endedAt: 1_000 * i + 60_000,
  tokens: 135_000,
  model: "Opus 5.5",
  prompt: null,
  result: null,
  error: null,
  ...over,
});

const wf = (over: Partial<WorkflowDetail> = {}): WorkflowDetail => ({
  runId: "wf_abc",
  name: "build",
  status: "done",
  phases: [],
  agents: [],
  notes: null,
  startedAt: 1_000,
  endedAt: 90_000,
  durationMs: 89_000,
  ...over,
});

test("a workflow with one phase and one agent", () => {
  const g = workflowGraph(
    wf({ phases: ["Build"], agents: [agent(1, "Build")] }),
    "s1",
    NOW
  );
  assert.equal(g.columns.length, 1);
  assert.equal(g.columns[0].name, "Build");
  assert.equal(g.where, "Finished");
  const step = flatSteps(g)[0];
  assert.equal(step.line, "1m 0s, 135k tokens");
  assert.deepEqual(step.pick, {
    kind: "agent",
    sessionId: "s1",
    agentId: "a1",
  });
});

test("a workflow with six phases and twenty agents, going and failed in the middle", () => {
  const phases = ["Plan", "Engine", "Screens", "Tests", "Review", "Ship"];
  const agents: WorkflowAgentDetail[] = [];
  for (let i = 0; i < 20; i++) {
    agents.push(agent(i, phases[Math.min(5, Math.floor(i / 4))]));
  }
  const done = workflowGraph(wf({ phases, agents }), "s1", NOW);
  assert.equal(done.columns.length, 6);
  assert.equal(done.where, "Finished all 6 phases");
  assert.equal(flatSteps(done).length, 20);

  const going = workflowGraph(
    wf({
      status: "running",
      phases,
      agents: agents
        .slice(0, 10)
        .map((a, i) => (i >= 8 ? { ...a, state: "going", endedAt: null } : a)),
    }),
    "s1",
    NOW
  );
  assert.equal(going.where, "Running: Screens, 2 of 6 phases done");
  assert.equal(going.columns[5].note, "Not started yet");
  assert.equal(
    flatSteps(going).find((s) => s.state === "going")!.endedAt,
    null
  );

  const failed = workflowGraph(
    wf({
      status: "failed",
      phases,
      agents: agents
        .slice(0, 8)
        .map((a, i) =>
          i === 5 ? { ...a, state: "failed", error: "Tests broke\nlong" } : a
        ),
    }),
    "s1",
    NOW
  );
  assert.equal(failed.where, "Failed at Engine");
  assert.equal(failed.current, "agent:a5");
  assert.equal(flatSteps(failed)[5].line, "Failed: Tests broke");
  assert.equal(failed.columns[4].note, "Nothing ran");
});

test("a workflow: undeclared phases follow, no phase is Other, no agents at all", () => {
  const g = workflowGraph(
    wf({
      phases: ["Plan"],
      agents: [agent(1, "Later"), agent(2, null), agent(3, "Plan")],
    }),
    "s1",
    NOW
  );
  assert.deepEqual(
    g.columns.map((c) => c.name),
    ["Plan", "Later", "Other"]
  );
  const none = workflowGraph(wf({ status: "running" }), "s1", NOW);
  assert.equal(none.columns.length, 1);
  assert.equal(none.columns[0].note, "No agents have started yet");
  assert.equal(none.where, "Running");
  assert.equal(
    workflowGraph(
      wf({
        status: "stopped",
        phases: ["A", "B"],
        agents: [agent(1, "A"), agent(2, "B", { state: "cancelled" })],
      }),
      "s1",
      NOW
    ).where,
    "Stopped in B"
  );
});

test("a script run and a background agent are one step", () => {
  const script = singleGraph({
    kind: "script",
    title: "test",
    state: "failed",
    startedAt: 1_000,
    endedAt: 5_000,
    exitCode: 2,
  });
  assert.equal(script.where, "Failed with code 2");
  assert.equal(flatSteps(script)[0].line, "Exited with code 2");
  assert.equal(
    singleGraph({
      kind: "script",
      title: "dev",
      state: "running",
      startedAt: 1_000,
      endedAt: null,
      inTerminal: true,
    }).where,
    "Running in a terminal"
  );
  const bg = singleGraph({
    kind: "agent",
    title: "Refactor",
    state: "passed",
    startedAt: 1_000,
    endedAt: null,
  });
  assert.equal(bg.where, "Finished");
  assert.equal(stepDuration(flatSteps(bg)[0], NOW), null);
});

test("state words and long names", () => {
  assert.equal(stepStateWord("going"), "Running");
  assert.equal(stepStateWord("skipped"), "Skipped");
  const long = "x".repeat(500);
  const g = commandGraph(cmd({ title: long }), NOW);
  assert.ok(flatSteps(g)[3].name.length <= 120);
});
