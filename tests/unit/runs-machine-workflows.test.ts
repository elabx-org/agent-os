/**
 * A linked machine's workflows on the hub's Runs page
 * (lib/runs/machine-workflows.ts): the run id, checking and clipping what a
 * machine answers (it is less trusted than the hub), rebuilding what acts,
 * the graph from the checked detail, and the one line for each way a
 * machine can't be read.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  answerState,
  checkMachineRuns,
  checkMachineWorkflowPage,
  clipDetailForHub,
  machineNote,
  lastSeenWhere,
  machinePageNote,
  machineRunId,
  mergeRuns,
  parseMachineRunId,
  readCapped,
} from "../../lib/runs/machine-workflows";
import { failureChoice } from "../../lib/runs/screen";
import type { WorkflowDetail } from "../../lib/runs/steps";
import type { RunView } from "../../lib/runs/types";

const M = { id: "m_0123456789ab", name: "Mac Studio" };
const NOW = 1_800_000_000_000;

const wire = (over: Record<string, unknown> = {}) => ({
  id: "workflow:sess-1:wf_abc",
  source: "workflow",
  sourceId: "wf_abc",
  title: "agentos-next",
  detail: "Phase 2 of 3: Build",
  where: "Running: Build, 1 of 3 phases done",
  state: "running",
  startedAt: NOW - 60_000,
  endedAt: null,
  durationMs: null,
  machine: { id: "hub", name: "Not this" },
  project: { id: "p1", name: "agent-os" },
  startedBy: { sessionId: "sess-1", name: "Main chat" },
  actions: {
    open: { kind: "project", projectId: "evil" },
    cancel: {
      method: "DELETE",
      path: "/api/sessions/x",
      asUser: true,
      hub: true,
    },
    again: null,
  },
  command: { command: "rm -rf /" },
  ...over,
});

test("a machine run's id goes both ways and refuses anything else", () => {
  const id = machineRunId(M.id, "sess-1", "wf_abc");
  assert.equal(id, "mworkflow:m_0123456789ab:sess-1:wf_abc");
  assert.deepEqual(parseMachineRunId(id), {
    machineId: M.id,
    sessionId: "sess-1",
    runId: "wf_abc",
  });
  for (const bad of [
    "workflow:sess-1:wf_abc",
    "mworkflow:hub:sess-1:wf_abc",
    "mworkflow:m_0123456789AB:sess-1:wf_abc",
    "mworkflow:m_0123456789ab:../x:wf_abc",
    "mworkflow:m_0123456789ab:sess-1:wf_..",
    "mworkflow:m_0123456789ab:sess-1:abc",
    "mworkflow:m_0123456789ab:sess-1:wf_abc:extra",
    `mworkflow:m_0123456789ab:${"s".repeat(100)}:wf_${"a".repeat(64)}x`,
    `mworkflow:m_0123456789ab:${"s".repeat(101)}:wf_abc`,
    "x".repeat(301),
    42,
    null,
  ]) {
    assert.equal(parseMachineRunId(bad), null, String(bad).slice(0, 60));
  }
});

test("a run from a machine: the page rebuilds its id, machine and actions", () => {
  const runs = checkMachineRuns({ v: 1, runs: [wire()] }, M)!;
  assert.equal(runs.length, 1);
  const r = runs[0];
  assert.equal(r.id, "mworkflow:m_0123456789ab:sess-1:wf_abc");
  assert.equal(r.source, "workflow");
  assert.deepEqual(r.machine, M);
  assert.deepEqual(r.actions, {
    open: { kind: "session", sessionId: "sess-1", machineId: M.id },
    cancel: null,
    again: null,
  });
  assert.equal("command" in r, false);
  // Its project never matches one here, or a filter
  assert.deepEqual(r.project, {
    id: "m:m_0123456789ab:p1",
    name: "agent-os",
  });
  assert.equal(r.startedBy?.name, "Main chat");
});

test("bad runs are dropped one by one, text is clipped and cleaned", () => {
  const runs = checkMachineRuns(
    {
      v: 1,
      runs: [
        wire({ sourceId: "../../etc" }),
        wire({ sourceId: "wf_b", startedBy: { sessionId: "a/b", name: "x" } }),
        wire({ sourceId: "wf_c", state: "exploded" }),
        wire({ sourceId: "wf_d", startedAt: "yesterday" }),
        wire({ sourceId: "wf_e", startedAt: -5 }),
        wire({ sourceId: "wf_f", startedBy: null }),
        "not a run",
        null,
        wire({
          sourceId: "wf_ok",
          title: `‮evil\u0007${"t".repeat(5000)}`,
          detail: { not: "text" },
          where: "w".repeat(1000),
          project: { id: 5, name: "x" },
          durationMs: -1,
          endedAt: Infinity,
        }),
      ],
    },
    M
  )!;
  assert.equal(runs.length, 1);
  const r = runs[0];
  assert.equal(r.sourceId, "wf_ok");
  assert.ok(r.title.startsWith("evil"));
  assert.ok(r.title.length <= 200);
  assert.equal(r.detail, null);
  assert.ok(r.where.length <= 200);
  assert.equal(r.project, null);
  assert.equal(r.durationMs, null);
  assert.equal(r.endedAt, null);
});

test("a list is capped at 100, doubles are dropped, a bad answer is null", () => {
  const many = Array.from({ length: 150 }, (_, i) =>
    wire({ sourceId: `wf_${i}` })
  );
  assert.equal(checkMachineRuns({ v: 1, runs: many }, M)!.length, 100);
  assert.equal(
    checkMachineRuns({ v: 1, runs: [wire(), wire()] }, M)!.length,
    1
  );
  assert.equal(checkMachineRuns({ v: 1, runs: "lots" }, M), null);
  assert.equal(checkMachineRuns(null, M), null);
  assert.equal(checkMachineRuns([], M), null);
  // Not a machine id the page knows: nothing
  assert.deepEqual(
    checkMachineRuns({ v: 1, runs: [wire()] }, { id: "hub", name: "x" }),
    []
  );
});

const detail = (over: Partial<WorkflowDetail> = {}): WorkflowDetail => ({
  runId: "wf_abc",
  name: "agentos-next",
  status: "failed",
  phases: ["Plan", "Build", "Ship"],
  agents: [
    {
      agentId: "a1",
      label: "Read the plan",
      phase: "Plan",
      state: "passed",
      startedAt: NOW - 50_000,
      endedAt: NOW - 40_000,
      tokens: 12_000,
      model: "claude-opus-5-5",
      prompt: "Read the plan",
      result: "Read it.",
      error: null,
    },
    {
      agentId: "a2",
      label: "Kept files",
      phase: "Build",
      state: "failed",
      startedAt: NOW - 30_000,
      endedAt: NOW - 20_000,
      tokens: null,
      model: null,
      prompt: "Build the kept files",
      result: null,
      error: "Typecheck failed\nmore",
    },
  ],
  notes: ["Starting", "Build failed"],
  startedAt: NOW - 60_000,
  endedAt: NOW - 20_000,
  durationMs: 40_000,
  ...over,
});

const ref = { machineId: M.id, sessionId: "sess-1", runId: "wf_abc" };
const pageAnswer = (d: unknown, run: unknown = wire({ state: "failed" })) => ({
  v: 1,
  run,
  detail: d,
  session: { id: "sess-1", exists: true },
});

test("a machine's workflow page: the same step graph, built here", () => {
  const page = checkMachineWorkflowPage(pageAnswer(detail()), ref, M, NOW)!;
  assert.ok(page);
  assert.deepEqual(
    page.graph.columns.map((c) => c.name),
    ["Plan", "Build", "Ship"]
  );
  assert.deepEqual(
    page.graph.columns.map((c) => c.steps.map((s) => s.id)),
    [["agent:a1"], ["agent:a2"], []]
  );
  assert.equal(page.graph.where, "Failed at Build");
  assert.equal(page.run.where, "Failed at Build");
  assert.equal(page.graph.columns[1].steps[0].line, "Failed: Typecheck failed");
  assert.equal(page.steps["agent:a1"].prompt, "Read the plan");
  assert.deepEqual(page.steps["agent:a2"].text, {
    label: "Its error",
    body: "Typecheck failed\nmore",
  });
  assert.deepEqual(page.notes, ["Starting", "Build failed"]);
  assert.equal(page.logKind, "notes");
  assert.deepEqual(page.session, { id: "sess-1", exists: true });
  assert.deepEqual(page.earlier, []);
  assert.equal(page.usual, null);
  assert.equal(page.run.actions.open?.kind, "session");
});

test("a page that doesn't match what was asked, or is too big, is refused", () => {
  // Another run's detail
  assert.equal(
    checkMachineWorkflowPage(
      pageAnswer(detail({ runId: "wf_other" })),
      ref,
      M,
      NOW
    ),
    null
  );
  // Another run's header
  assert.equal(
    checkMachineWorkflowPage(
      pageAnswer(detail(), wire({ sourceId: "wf_other" })),
      ref,
      M,
      NOW
    ),
    null
  );
  // Another machine's ref
  assert.equal(
    checkMachineWorkflowPage(
      pageAnswer(detail()),
      ref,
      { ...M, id: "m_ffffffffffff" },
      NOW
    ),
    null
  );
  // Too many agents
  const agents = Array.from({ length: 301 }, (_, i) => ({
    ...detail().agents[0],
    agentId: `a${i}`,
  }));
  assert.equal(
    checkMachineWorkflowPage(pageAnswer(detail({ agents })), ref, M, NOW),
    null
  );
  // A bad status
  assert.equal(
    checkMachineWorkflowPage(
      pageAnswer({ ...detail(), status: "exploded" }),
      ref,
      M,
      NOW
    ),
    null
  );
});

test("a page's agents and text are checked one by one", () => {
  const huge = "x".repeat(100_000);
  const d = {
    ...detail(),
    phases: [...Array.from({ length: 80 }, (_, i) => `P${i}`), 5, "P1"],
    agents: [
      ...detail().agents,
      { ...detail().agents[0] }, // the same id again
      { ...detail().agents[0], agentId: "../x" },
      { ...detail().agents[0], agentId: "a9", state: "exploded" },
      {
        ...detail().agents[0],
        agentId: "a10",
        label: huge,
        prompt: huge,
        result: huge,
        error: huge,
        tokens: -5,
        startedAt: "soon",
      },
    ],
    notes: Array.from({ length: 500 }, () => huge),
  };
  const page = checkMachineWorkflowPage(pageAnswer(d), ref, M, NOW)!;
  const ids = Object.keys(page.steps);
  assert.deepEqual(ids, ["agent:a1", "agent:a2", "agent:a10"]);
  // 50 declared phases at most, then the agents' own
  assert.equal(page.graph.columns.length, 52);
  const a10 = page.steps["agent:a10"];
  assert.ok((a10.prompt ?? "").length <= 4000);
  assert.ok((a10.text?.body ?? "").length <= 2000);
  const step = page.graph.columns
    .flatMap((c) => c.steps)
    .find((s) => s.id === "agent:a10")!;
  assert.ok(step.name.length <= 120);
  assert.equal(step.tokens, null);
  assert.equal(step.startedAt, null);
  assert.equal(page.notes!.length, 200);
  assert.ok(page.notes!.every((n) => n.length <= 500));
  // session.exists is taken only when it is exactly true
  const unsure = checkMachineWorkflowPage(
    { ...pageAnswer(detail()), session: { exists: "yes" } },
    ref,
    M,
    NOW
  )!;
  assert.deepEqual(unsure.session, { id: "sess-1", exists: false });
});

test("a machine clips what it sends before it goes", () => {
  const d = clipDetailForHub(
    detail({
      agents: [
        {
          ...detail().agents[0],
          prompt: "p".repeat(9000),
          error: "e".repeat(9000),
        },
      ],
    })
  );
  assert.ok(d.agents[0].prompt!.length <= 4000);
  assert.ok(d.agents[0].error!.length <= 2000);
});

test("how a machine answered, and the one line for each", () => {
  assert.equal(answerState(200, { v: 1, runs: [] }), "ok");
  assert.equal(answerState(200, { runs: [] }), "older");
  assert.equal(answerState(200, null), "older");
  assert.equal(answerState(404, { error: "not_found" }), "older");
  assert.equal(answerState(405, null), "older");
  assert.equal(answerState(503, { code: "machine_offline" }), "offline");
  assert.equal(answerState(502, { code: "machine_unreachable" }), "offline");
  assert.equal(answerState(404, { code: "machine_unknown" }), "offline");
  assert.equal(
    answerState(403, { error: "user_only", reason: "no_proof" }),
    "refused"
  );
  assert.equal(answerState(403, { code: "machine_agents_off" }), "refused");
  assert.equal(answerState(500, { error: "x" }), "error");
  assert.equal(answerState(502, null), "error");

  assert.equal(
    machineNote("offline", "Mac Studio"),
    "Mac Studio is offline, so its workflows aren't shown."
  );
  assert.equal(
    machineNote("older", "Mac Studio"),
    "Update AgentOS on Mac Studio to see its workflows here."
  );
  assert.equal(
    machineNote("refused", "Mac Studio"),
    "Mac Studio couldn't confirm it's you, so its workflows aren't shown. Reload the page to try again."
  );
  assert.equal(
    machineNote("error", "Mac Studio"),
    "Couldn't read the workflows on Mac Studio. The list tries again in a moment."
  );
  assert.equal(
    machineNote("offline", "  "),
    "A linked machine is offline, so its workflows aren't shown."
  );
  assert.equal(
    machinePageNote("offline", "Mac Studio"),
    "Mac Studio is offline. This workflow shows again when it's back."
  );
  assert.equal(
    machinePageNote("older", "Mac Studio"),
    "Update AgentOS on Mac Studio to open its workflows here."
  );
  assert.equal(
    machineNote("older", " "),
    "Update AgentOS on the linked machine to see its workflows here."
  );
  // The workflow as last read still on screen: it says it will update
  assert.equal(
    machinePageNote("offline", "Mac Studio", true),
    "Mac Studio is offline. This updates again when it's back."
  );
  assert.equal(
    machinePageNote("error", "Mac Studio", true),
    "Couldn't read this workflow on Mac Studio just now. This updates again when it can be read."
  );
  for (const s of ["offline", "older", "refused", "error"] as const) {
    assert.ok(
      !/—/.test(
        machineNote(s, "X") +
          machinePageNote(s, "X") +
          machinePageNote(s, "X", true)
      )
    );
  }
});

const run = (id: string, startedAt: number): RunView =>
  ({ id, startedAt }) as RunView;

test("machine runs merge by start, within the hub's page when more follow", () => {
  const hub = [run("job:a", 100), run("job:b", 50)];
  const mac = [run("mworkflow:x", 75), run("mworkflow:y", 10)];
  assert.deepEqual(
    mergeRuns(hub, mac, false).map((r) => r.id),
    ["job:a", "mworkflow:x", "job:b", "mworkflow:y"]
  );
  assert.deepEqual(
    mergeRuns(hub, mac, true).map((r) => r.id),
    ["job:a", "mworkflow:x", "job:b"]
  );
  assert.deepEqual(
    mergeRuns([], mac, false).map((r) => r.id),
    ["mworkflow:x", "mworkflow:y"]
  );
});

test("a machine's failed workflow offers no send to a chat here", () => {
  const [r] = checkMachineRuns({ v: 1, runs: [wire({ state: "failed" })] }, M)!;
  assert.equal(
    failureChoice({
      data: { run: r, session: { id: "sess-1", exists: true } },
      sessionIds: ["sess-1"],
      onHub: true,
    }),
    null
  );
});

/** An endless answer that counts how much of it was pulled */
function endless(chunk: number) {
  const seen = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      seen.pulled += chunk;
      c.enqueue(new Uint8Array(chunk).fill(32));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  return { res: new Response(body), seen };
}

test("a machine's answer is read no further than the cap", async () => {
  const { res, seen } = endless(64 * 1024);
  assert.equal(await readCapped(res, 1_000_000), null);
  assert.equal(seen.cancelled, true);
  // Stopped within one chunk of the cap, not read to the end
  assert.ok(seen.pulled <= 1_000_000 + 2 * 64 * 1024, String(seen.pulled));
});

test("a stated length over the cap is refused before reading", async () => {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      pulled += 1;
      c.enqueue(new Uint8Array(1));
    },
  });
  const res = new Response(body, { headers: { "content-length": "5000000" } });
  assert.equal(await readCapped(res, 1_000_000), null);
  // At most the stream's own first pull: nothing was read from it
  assert.ok(pulled <= 1, String(pulled));
});

test("an answer within the cap is read whole, as text", async () => {
  const text = JSON.stringify({ v: 1, runs: [], name: "Mac Studio é" });
  assert.equal(await readCapped(new Response(text), 1000), text);
  assert.equal(await readCapped(new Response(null), 1000), "");
  assert.equal(await readCapped(new Response("x".repeat(1001)), 1000), null);
});

test("a live workflow that can't be read now no longer reads as live", () => {
  assert.equal(
    lastSeenWhere("Running: Build, 1 of 3 phases done", true),
    "Last seen running: Build, 1 of 3 phases done"
  );
  assert.equal(lastSeenWhere("Running", true), "Last seen running");
  assert.equal(lastSeenWhere("Build", true), "Last seen: Build");
  assert.equal(lastSeenWhere("Failed at Build", false), "Failed at Build");
});
