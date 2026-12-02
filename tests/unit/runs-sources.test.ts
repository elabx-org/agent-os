import test from "node:test";
import assert from "node:assert/strict";
import type { Job, JobState } from "../../lib/jobs/types";
import type { ScriptRun } from "../../lib/project-config-types";
import type { WorkflowInfo } from "../../lib/claude-workflows";
import type { BackgroundAgent } from "../../lib/claude-background";
import { jobToRun } from "../../lib/runs/sources/jobs";
import { inTerminal, scriptToRun } from "../../lib/runs/sources/scripts";
import { phaseLine, workflowToRun } from "../../lib/runs/sources/workflows";
import { agentRunState, agentToRun } from "../../lib/runs/sources/agents";

const HUB = { id: "hub", name: "Unraid" };

const job = (over: Partial<Job> = {}): Job => ({
  id: "job_0123456789ab",
  machineId: "m_000000000001",
  machineName: "Mac Studio",
  sessionId: "s1",
  sessionName: "Closed layout toolbar",
  projectId: "p1",
  title: "iOS build and check",
  task: "Build it\nthen test it",
  state: "running",
  step: "Building",
  question: null,
  jobSession: null,
  code: null,
  result: null,
  changed: null,
  patch: null,
  error: null,
  via: "chat",
  createdAt: 1_000,
  startedAt: 2_000,
  endedAt: null,
  ahead: 0,
  ...over,
});

test("a job maps every state, its chat, and its actions", () => {
  const want: Record<JobState, string> = {
    queued: "queued",
    sending: "running",
    running: "running",
    waiting: "waiting",
    done: "passed",
    failed: "failed",
    stopped: "cancelled",
  };
  const names = new Map([["p1", "feather-builder"]]);
  for (const [state, mapped] of Object.entries(want)) {
    assert.equal(
      jobToRun(job({ state: state as JobState }), names).state,
      mapped
    );
  }
  const live = jobToRun(job(), names);
  assert.equal(live.id, "job:job_0123456789ab");
  assert.equal(live.sourceId, "job_0123456789ab");
  assert.equal(live.detail, "Building");
  assert.equal(live.startedAt, 2_000);
  assert.equal(live.durationMs, null);
  assert.deepEqual(live.machine, { id: "m_000000000001", name: "Mac Studio" });
  assert.deepEqual(live.project, { id: "p1", name: "feather-builder" });
  assert.deepEqual(live.startedBy, {
    sessionId: "s1",
    name: "Closed layout toolbar",
  });
  assert.deepEqual(live.actions.open, {
    kind: "session",
    sessionId: "s1",
    machineId: null,
  });
  assert.deepEqual(live.actions.cancel, {
    method: "DELETE",
    path: "/api/jobs/job_0123456789ab",
    asUser: true,
    hub: true,
  });
  assert.equal(live.actions.again, null);

  const done = jobToRun(job({ state: "done", endedAt: 5_000 }), names);
  assert.equal(done.durationMs, 3_000);
  assert.equal(done.actions.cancel, null);
  assert.deepEqual(done.actions.again, {
    method: "POST",
    path: "/api/jobs",
    body: { again: "job_0123456789ab" },
    asUser: true,
    hub: true,
  });
  assert.equal(done.detail, null);

  // Never sent from a chat: nothing to open, nothing to run again
  const loose = jobToRun(
    job({
      state: "failed",
      sessionId: null,
      sessionName: null,
      error: "No disk",
      projectId: null,
    }),
    names
  );
  assert.equal(loose.startedBy, null);
  assert.equal(loose.actions.open, null);
  assert.equal(loose.actions.again, null);
  assert.equal(loose.detail, "No disk");
  assert.equal(loose.project, null);

  const asks = jobToRun(
    job({ state: "waiting", question: "Which simulator?" }),
    names
  );
  assert.equal(asks.detail, "Which simulator?");
  const queued = jobToRun(
    job({ state: "queued", startedAt: null, title: " " }),
    names
  );
  assert.equal(queued.startedAt, 1_000);
  assert.equal(queued.title, "Build it");
});

const script = (over: Partial<ScriptRun> = {}): ScriptRun => ({
  id: "sr_abc123",
  project_id: "p1",
  script_id: "test",
  command: "npm test",
  status: "passed",
  exit_code: 0,
  pid: null,
  log_path: "/logs/script-sr_abc123.log",
  started_at: 10_000,
  finished_at: 14_000,
  ...over,
});

test("a script run: its name, command, and a stop only in the background", () => {
  const done = scriptToRun(script(), "Unit tests", "agent-os", HUB);
  assert.equal(done.id, "script:sr_abc123");
  assert.equal(done.title, "Unit tests");
  assert.equal(done.detail, "npm test");
  assert.equal(done.state, "passed");
  assert.equal(done.durationMs, 4_000);
  assert.deepEqual(done.machine, HUB);
  assert.deepEqual(done.project, { id: "p1", name: "agent-os" });
  assert.equal(done.startedBy, null);
  assert.deepEqual(done.actions.open, { kind: "project", projectId: "p1" });
  assert.equal(done.actions.cancel, null);
  assert.equal(done.actions.again, null);

  const failed = scriptToRun(
    script({ status: "failed", exit_code: 2 }),
    null,
    null,
    HUB
  );
  assert.equal(failed.title, "test");
  assert.equal(failed.detail, "npm test · exit 2");
  assert.equal(
    scriptToRun(script({ status: "stopped" }), null, null, HUB).state,
    "cancelled"
  );

  const bg = scriptToRun(
    script({ status: "running", finished_at: null }),
    "T",
    "P",
    HUB
  );
  assert.deepEqual(bg.actions.cancel, {
    method: "POST",
    path: "/api/script-runs/sr_abc123/stop",
    asUser: true,
    hub: true,
  });
  assert.equal(bg.endedAt, null);
  assert.equal(inTerminal(bg), false);
  const term = scriptToRun(
    script({ status: "running", finished_at: null, log_path: null }),
    "T",
    "P",
    HUB
  );
  assert.equal(term.actions.cancel, null);
  assert.equal(inTerminal(term), true);
});

const wf = (over: Partial<WorkflowInfo> = {}): WorkflowInfo => ({
  runId: "wf_one",
  name: "agentos-next-build",
  status: "running",
  phase: "Build",
  phases: ["Plan", "Build", "Check", "Ship"],
  agents: [],
  startedAt: "2026-12-02T10:00:00.000Z",
  updatedAt: "2026-12-02T10:05:00.000Z",
  ...over,
});

test("a workflow run belongs to its chat", () => {
  const session = { id: "s9", name: "Runs page", project_id: "p2" };
  const live = workflowToRun(wf(), session, "agent-os", HUB)!;
  assert.equal(live.id, "workflow:s9:wf_one");
  assert.equal(live.detail, "Phase 2 of 4: Build");
  assert.equal(live.state, "running");
  assert.equal(live.endedAt, null);
  assert.deepEqual(live.startedBy, { sessionId: "s9", name: "Runs page" });
  assert.deepEqual(live.actions, {
    open: { kind: "session", sessionId: "s9", machineId: null },
    cancel: null,
    again: null,
  });
  const done = workflowToRun(wf({ status: "done" }), session, "agent-os", HUB)!;
  assert.equal(done.state, "passed");
  assert.equal(done.durationMs, 300_000);
  assert.equal(
    workflowToRun(wf({ status: "stopped" }), session, null, HUB)!.state,
    "cancelled"
  );
  assert.equal(
    workflowToRun(wf({ status: "failed" }), session, null, HUB)!.state,
    "failed"
  );
  assert.equal(
    workflowToRun(wf({ startedAt: "never" }), session, null, HUB),
    null
  );
  // File times that end "before" they start: how long is unknown
  assert.equal(
    workflowToRun(
      wf({ status: "done", updatedAt: "2026-12-02T09:00:00.000Z" }),
      session,
      null,
      HUB
    )!.durationMs,
    null
  );
  assert.equal(phaseLine({ phase: "Odd", phases: [] }), "Odd");
  assert.equal(phaseLine({ phase: null, phases: ["A"] }), null);
  assert.equal(
    workflowToRun(wf(), { ...session, project_id: null }, null, HUB)!.project,
    null
  );
});

const agent = (over: Partial<BackgroundAgent> = {}): BackgroundAgent => ({
  id: "bg-1",
  name: "Tidy the docs",
  cwd: "/work/app/docs",
  state: "working",
  sessionId: "conv-1",
  startedAt: 50_000,
  ...over,
});

test("a background agent: parked ones are sessions, not runs", () => {
  const projects = [{ id: "app", name: "App", working_directory: "/work/app" }];
  const live = agentToRun(agent(), projects, HUB)!;
  assert.equal(live.id, "agent:bg-1");
  assert.equal(live.state, "running");
  assert.deepEqual(live.project, { id: "app", name: "App" });
  assert.deepEqual(live.actions.open, { kind: "agent", agentId: "bg-1" });
  assert.deepEqual(live.actions.cancel, {
    method: "DELETE",
    path: "/api/background-agents/bg-1",
    asUser: true,
    hub: true,
  });
  assert.equal(live.startedBy, null);
  assert.equal(
    agentToRun(agent({ state: "done" }), projects, HUB)!.actions.cancel,
    null
  );
  assert.equal(
    agentToRun(agent({ agentOsSessionId: "s1" }), projects, HUB),
    null
  );
  assert.equal(agentToRun(agent({ startedAt: 0 }), projects, HUB), null);
  assert.equal(agentRunState("blocked"), "waiting");
  assert.equal(agentRunState("completed"), "passed");
  assert.equal(agentRunState("idle"), "passed");
  assert.equal(agentRunState("error"), "failed");
  assert.equal(agentRunState("killed"), "cancelled");
});

test("text from any source is cut to a length, a script's exit kept", () => {
  const long = "x".repeat(5_000);
  const session = { id: "s9", name: long, project_id: null };
  const flow = workflowToRun(
    wf({ name: long, phase: long }),
    session,
    null,
    HUB
  )!;
  assert.equal(flow.title.length, 200);
  assert.ok(flow.title.endsWith("…"));
  assert.equal(flow.startedBy!.name.length, 200);
  assert.ok(flow.detail!.length <= 2000);
  assert.equal(agentToRun(agent({ name: long }), [], HUB)!.title.length, 200);
  assert.equal(
    jobToRun(job({ title: "", task: long }), new Map()).title.length,
    200
  );
  const failed = scriptToRun(
    script({ status: "failed", exit_code: 3, command: long }),
    long,
    null,
    HUB
  );
  assert.equal(failed.title.length, 200);
  assert.ok(failed.detail!.endsWith("… · exit 3"));
  assert.equal(failed.detail!.length, 2000 + " · exit 3".length);
  // Short text is left as it is
  assert.equal(
    scriptToRun(script(), "Unit tests", null, HUB).title,
    "Unit tests"
  );
});

test("a command run: its result, its chat, and its actions", async () => {
  const { commandToRun } = await import("../../lib/runs/sources/commands");
  const base = {
    id: "cmd_0123456789ab",
    machineId: "m_000000000001",
    machineName: "Mac Studio",
    title: "",
    command: "npm test\nnpm run lint",
    state: "running" as const,
    endReason: null,
    exitCode: null,
    step: null,
    error: null,
    via: "chat" as const,
    sessionId: "s1",
    sessionName: "Closed layout toolbar",
    codeFrom: {
      kind: "session" as const,
      id: "s1",
      name: "Closed layout toolbar",
    },
    projectId: "p1",
    code: null,
    limitMs: 30 * 60_000,
    createdAt: 1_000,
    startedAt: 2_000,
    endedAt: null,
    ahead: 0,
    offline: false,
    sentAt: null,
    setupAt: null,
    endStage: null,
    signal: null,
    keep: [],
    kept: {
      asked: [],
      state: "none" as const,
      items: [],
      expiresAt: null,
      machineName: "Mac Studio",
    },
    log: {
      size: 10,
      final: false,
      dropped: 0,
      cutAt: null,
      gone: false,
      held: false,
    },
  };
  const names = new Map([["p1", "agent-os"]]);
  const going = commandToRun(base, names, HUB, 62_000);
  assert.equal(going.id, "command:cmd_0123456789ab");
  assert.equal(going.source, "command");
  assert.equal(going.state, "running");
  assert.equal(going.title, "npm test");
  assert.equal(going.detail, "Running on Mac Studio for 1m 0s");
  assert.equal(going.startedBy?.sessionId, "s1");
  assert.deepEqual(going.actions.cancel, {
    method: "DELETE",
    path: "/api/commands/cmd_0123456789ab",
    asUser: true,
    hub: true,
  });
  assert.equal(going.actions.again, null);
  assert.equal(going.command?.command, "npm test\nnpm run lint");
  const failed = commandToRun(
    {
      ...base,
      state: "failed",
      endReason: "exit",
      exitCode: 2,
      endedAt: 32_000,
    },
    names,
    HUB
  );
  assert.equal(failed.state, "failed");
  assert.equal(failed.detail, "Exited with code 2 after 30s");
  assert.equal(failed.durationMs, 30_000);
  assert.deepEqual(failed.actions.again?.body, { again: "cmd_0123456789ab" });
  // The user's, on this server
  const mine = commandToRun(
    {
      ...base,
      via: "user",
      sessionId: null,
      sessionName: null,
      machineId: "hub",
      state: "stopped",
      endReason: "cancelled",
      endedAt: 3_000,
    },
    names,
    HUB
  );
  assert.equal(mine.startedBy, null);
  assert.deepEqual(mine.machine, HUB);
  assert.equal(mine.state, "cancelled");
  assert.deepEqual(mine.actions.open, { kind: "project", projectId: "p1" });
});
