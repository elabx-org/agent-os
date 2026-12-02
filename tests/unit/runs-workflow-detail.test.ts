/**
 * A workflow run in full (lib/runs/workflow-detail.ts), read from a
 * session's folder as Claude Code leaves it: going, ended, killed, an agent
 * that errored, a journal "failed" event, no phases declared, and the
 * run's narrator lines.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseWorkflowDetail,
  readWorkflowDetail,
} from "../../lib/runs/workflow-detail";
import { flatSteps, workflowGraph } from "../../lib/runs/steps";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-wfdetail-"));
let n = 0;

interface Seed {
  journal: object[];
  summary?: object;
  agents?: Record<string, { ts: string; prompt: string }>;
  script?: string;
}

function seed(s: Seed): { transcript: string; runId: string } {
  const runId = `wf_test${++n}`;
  const transcript = path.join(root, `session${n}.jsonl`);
  fs.writeFileSync(transcript, "");
  const base = transcript.replace(/\.jsonl$/, "");
  const dir = path.join(base, "subagents", "workflows", runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "journal.jsonl"),
    s.journal.map((e) => JSON.stringify(e)).join("\n") + "\n"
  );
  for (const [id, a] of Object.entries(s.agents ?? {})) {
    fs.writeFileSync(
      path.join(dir, `agent-${id}.jsonl`),
      JSON.stringify({
        type: "user",
        timestamp: a.ts,
        message: { role: "user", content: a.prompt },
      }) + "\n"
    );
  }
  if (s.summary) {
    fs.mkdirSync(path.join(base, "workflows"), { recursive: true });
    fs.writeFileSync(
      path.join(base, "workflows", `${runId}.json`),
      JSON.stringify(s.summary)
    );
  }
  if (s.script) {
    fs.mkdirSync(path.join(base, "workflows", "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(base, "workflows", "scripts", `build-${runId}.js`),
      s.script
    );
  }
  return { transcript, runId };
}

test("a running workflow: agents going and done, times from their files", async () => {
  const { transcript, runId } = seed({
    journal: [
      { type: "started", agentId: "a1", label: "Plan it", phase: "Plan" },
      { type: "result", agentId: "a1", result: "The plan is X." },
      { type: "started", agentId: "a2", label: "Build engine", phase: "Build" },
    ],
    agents: {
      a1: {
        ts: "2026-12-01T10:00:00.000Z",
        prompt: "Plan the work\nin detail",
      },
      a2: { ts: "2026-12-01T10:05:00.000Z", prompt: "Build the engine" },
    },
    script: `export const meta = { name: "build", phases: [{ title: "Plan" }, { title: "Build" }, { title: "Ship" }] }`,
  });
  const d = (await readWorkflowDetail(transcript, runId))!;
  assert.equal(d.status, "running");
  assert.deepEqual(d.phases, ["Plan", "Build", "Ship"]);
  const [a1, a2] = d.agents;
  assert.equal(a1.state, "passed");
  assert.equal(a1.startedAt, Date.parse("2026-12-01T10:00:00.000Z"));
  assert.ok(a1.endedAt);
  assert.equal(a1.result, "The plan is X.");
  assert.equal(a1.prompt, "Plan the work in detail");
  assert.equal(a2.state, "going");
  assert.equal(a2.endedAt, null);
  assert.equal(d.notes, null);
  const g = workflowGraph(d, "s1", Date.now());
  assert.equal(g.where, "Running: Build, 1 of 3 phases done");
  assert.equal(g.columns[2].note, "Not started yet");
});

test("an ended workflow: the summary's states, times, tokens and notes", async () => {
  const { transcript, runId } = seed({
    journal: [
      { type: "started", agentId: "a1", label: "Tests", phase: "Check" },
      { type: "result", agentId: "a1", result: "ok" },
      { type: "started", agentId: "a2", label: "Lint", phase: "Check" },
    ],
    summary: {
      status: "failed",
      startTime: 1_700_000_000_000,
      durationMs: 600_000,
      workflowName: "check",
      logs: ["Starting checks", "x".repeat(900)],
      workflowProgress: [
        { type: "workflow_phase", title: "Check" },
        {
          type: "workflow_agent",
          agentId: "a1",
          label: "Tests",
          phaseTitle: "Check",
          state: "done",
          startedAt: 1_700_000_001_000,
          durationMs: 120_000,
          tokens: 135_000,
          promptPreview: "Run the tests",
          resultPreview: "All 40 ran",
        },
        {
          type: "workflow_agent",
          agentId: "a2",
          label: "Lint",
          phaseTitle: "Check",
          state: "error",
          startedAt: "2023-11-14T22:13:21.000Z",
          durationMs: 30_000,
          error: "Lint crashed\nstack",
        },
      ],
    },
  });
  const d = (await readWorkflowDetail(transcript, runId))!;
  assert.equal(d.status, "failed");
  assert.equal(d.name, "check");
  assert.deepEqual(d.phases, ["Check"]);
  const [a1, a2] = d.agents;
  assert.equal(a1.state, "passed");
  assert.equal(a1.endedAt, 1_700_000_001_000 + 120_000);
  assert.equal(a1.tokens, 135_000);
  assert.equal(a1.result, "All 40 ran");
  assert.equal(a2.state, "failed");
  assert.equal(a2.error, "Lint crashed\nstack");
  assert.equal(a2.endedAt! - a2.startedAt!, 30_000);
  assert.equal(d.notes!.length, 2);
  assert.ok(d.notes![1].length <= 500);
  const g = workflowGraph(d, "s1", Date.now());
  assert.equal(g.where, "Failed at Check");
  assert.equal(flatSteps(g)[1].line, "Failed: Lint crashed");
});

test("a killed workflow: unfinished agents were cancelled", async () => {
  const { transcript, runId } = seed({
    journal: [
      { type: "started", agentId: "a1", label: "Long one", phase: "Work" },
    ],
    summary: {
      status: "killed",
      workflowName: "long",
      workflowProgress: [
        { type: "workflow_phase", title: "Work" },
        {
          type: "workflow_agent",
          agentId: "a1",
          label: "Long one",
          state: "progress",
        },
      ],
    },
  });
  const d = (await readWorkflowDetail(transcript, runId))!;
  assert.equal(d.status, "stopped");
  assert.equal(d.agents[0].state, "cancelled");
  assert.equal(workflowGraph(d, "s1", Date.now()).where, "Stopped in Work");
});

test("a journal 'failed' event fails the agent when there is no summary", () => {
  const d = parseWorkflowDetail({
    runId: "wf_x",
    info: null,
    summary: null,
    journal: [
      JSON.stringify({ type: "started", agentId: "a1", label: "One" }),
      JSON.stringify({ type: "failed", agentId: "a1", error: "boom" }),
    ].join("\n"),
    agents: {},
  });
  assert.equal(d.agents[0].state, "failed");
  assert.equal(d.agents[0].error, "boom");
  assert.equal(d.agents[0].phase, null);
  // No phases declared: agents with none go under Other
  const g = workflowGraph(d, "s1", Date.now());
  assert.equal(g.columns[0].name, "Other");
});

test("a bad run id, and a run that isn't there", async () => {
  const { transcript } = seed({ journal: [] });
  assert.equal(await readWorkflowDetail(transcript, "../../etc"), null);
  assert.equal(await readWorkflowDetail(transcript, "wf_nothere"), null);
});
