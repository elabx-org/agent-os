/**
 * The run page's own decisions (lib/runs/screen.ts): its tabs, a step's
 * words, when a failure can go to its chat and what the note holds, the
 * touch bar's actions, which links open a run.
 */

import test from "node:test";
import assert from "node:assert/strict";
import type { KeptView } from "../../lib/commands/keep";
import type { RunPageData } from "../../lib/runs/page";
import {
  agentEndText,
  draftInput,
  failureChoice,
  footActions,
  isRunLink,
  panelTabs,
  reportedText,
  stepLabel,
  stepMeta,
} from "../../lib/runs/screen";
import type { RunGraph, RunStep } from "../../lib/runs/steps";
import type { RunView } from "../../lib/runs/types";

const run = (over: Partial<RunView> = {}): RunView => ({
  id: "command:cmd_0123456789ab",
  source: "command",
  sourceId: "cmd_0123456789ab",
  title: "Unit tests",
  detail: null,
  where: "Failed at Unit tests",
  state: "failed",
  startedAt: 1_000,
  endedAt: 50_000,
  durationMs: 49_000,
  machine: { id: "m1", name: "Mac Studio" },
  project: null,
  startedBy: { sessionId: "s1", name: "Closed layout toolbar" },
  actions: { open: null, cancel: null, again: null },
  ...over,
});

const kept = (over: Partial<KeptView> = {}): KeptView => ({
  asked: [],
  state: "none",
  items: [],
  expiresAt: null,
  machineName: "Mac Studio",
  ...over,
});

const step = (over: Partial<RunStep> = {}): RunStep => ({
  id: "run",
  name: "Unit tests",
  state: "failed",
  startedAt: 1_000,
  endedAt: 49_000,
  line: null,
  pick: { kind: "run" },
  ...over,
});

const graph = (steps: RunStep[]): RunGraph => ({
  columns: [{ id: "c", name: "Tests", steps }],
  current: steps[0]?.id ?? null,
  where: "x",
  done: 0,
  total: 1,
});

const page = (over: Partial<RunPageData> = {}): RunPageData => ({
  run: run(),
  graph: graph([]),
  summary: null,
  steps: {},
  notes: null,
  kept: kept(),
  changes: null,
  earlier: [],
  usual: null,
  tail: null,
  session: { id: "s1", exists: true },
  logKind: "command",
  ...over,
});

test("tabs: a command without keep has Summary and Log only", () => {
  assert.deepEqual(
    panelTabs(page()).map((t) => t.id),
    ["summary", "log"]
  );
});

test("tabs: kept files show with their count once asked", () => {
  const tabs = panelTabs(
    page({
      kept: kept({
        asked: ["build/App.app", "missing.txt"],
        state: "done",
        items: [
          {
            n: 0,
            path: "build/App.app",
            name: "App.app.tar.gz",
            kind: "folder",
            size: 10,
            changed: false,
            leftOut: 0,
          },
          { path: "missing.txt", why: "missing", text: "x" },
        ],
      }),
    })
  );
  assert.deepEqual(tabs[2], { id: "kept", label: "Kept files 1" });
  const pending = panelTabs(
    page({ kept: kept({ asked: ["a"], state: "pending" }) })
  );
  assert.deepEqual(pending[2], { id: "kept", label: "Kept files" });
});

test("tabs: a job has Changes once it has them, no Log; a workflow always a Log", () => {
  const job = page({
    run: run({ source: "job", id: "job:job_0123456789ab" }),
    kept: null,
    logKind: null,
    changes: { files: [], more: 0, tooBig: false, patch: false },
  });
  assert.deepEqual(
    panelTabs(job).map((t) => t.id),
    ["summary", "changes"]
  );
  const wf = page({ run: run({ source: "workflow" }), logKind: null });
  assert.deepEqual(
    panelTabs(wf).map((t) => t.id),
    ["summary", "log"]
  );
  const agent = page({ run: run({ source: "agent" }), logKind: null });
  assert.deepEqual(
    panelTabs(agent).map((t) => t.id),
    ["summary"]
  );
});

test("a step's words: always the state word, then time and tokens where known", () => {
  assert.equal(stepMeta(step(), 0), "Failed · 48s");
  assert.equal(
    stepMeta(step({ state: "skipped", startedAt: null, endedAt: null }), 0),
    "Skipped"
  );
  assert.equal(
    stepMeta(step({ state: "going", endedAt: null }), 70_000),
    "Running · 1m 9s"
  );
  assert.equal(
    stepMeta(step({ state: "passed", tokens: 135_000 }), 0),
    "Passed · 48s · 135k tokens"
  );
  assert.equal(stepLabel(step(), 0), "Unit tests, Failed, 48s");
});

test("a going wait is said as waiting, never as running", () => {
  const wait = (stage: "queue" | "question" | "send" | "setup") =>
    step({
      state: "going",
      endedAt: null,
      pick: { kind: "stage", stage },
    });
  assert.equal(stepMeta(wait("queue"), 70_000), "Waiting its turn · 1m 9s");
  assert.equal(
    stepLabel(wait("queue"), 70_000),
    "Unit tests, Waiting its turn, 1m 9s"
  );
  assert.equal(stepMeta(wait("question"), 70_000), "Waiting for you · 1m 9s");
  assert.equal(stepMeta(wait("send"), 70_000), "Sending · 1m 9s");
  assert.equal(stepMeta(wait("setup"), 70_000), "Setting up · 1m 9s");
  // Done waiting: the plain state word
  assert.equal(
    stepMeta({ ...wait("queue"), state: "passed", endedAt: 49_000 }, 0),
    "Passed · 48s"
  );
});

test("an agent's end in a sentence, saying less where a time isn't stored", () => {
  assert.equal(
    agentEndText(step({ state: "passed", tokens: 980 }), 0),
    "Finished in 48s, 980 tokens."
  );
  assert.equal(
    agentEndText(step({ state: "failed", startedAt: null }), 0),
    "Failed."
  );
  assert.equal(
    agentEndText(step({ state: "cancelled", startedAt: null }), 0),
    "Stopped before it finished."
  );
});

test("send the failure: only a failed run from a chat here that still exists", () => {
  const ids = ["s1"];
  assert.equal(
    failureChoice({ data: page(), sessionIds: ids, onHub: true }),
    "send"
  );
  assert.equal(
    failureChoice({
      data: page({ run: run({ state: "passed" }) }),
      sessionIds: ids,
      onHub: true,
    }),
    null
  );
  assert.equal(
    failureChoice({
      data: page({ run: run({ startedBy: null }) }),
      sessionIds: ids,
      onHub: true,
    }),
    null
  );
  // A tab on a linked machine: the chat isn't here to open
  assert.equal(
    failureChoice({ data: page(), sessionIds: ids, onHub: false }),
    null
  );
  assert.equal(
    failureChoice({ data: page(), sessionIds: [], onHub: true }),
    "gone"
  );
  assert.equal(
    failureChoice({
      data: page({ session: { id: "s1", exists: false } }),
      sessionIds: ids,
      onHub: true,
    }),
    "gone"
  );
  for (const source of ["script", "agent"] as const)
    assert.equal(
      failureChoice({
        data: page({ run: run({ source }) }),
        sessionIds: ids,
        onHub: true,
      }),
      null
    );
});

test("the note's facts: a command's summary and tail; a workflow's failed agents", () => {
  const cmd = draftInput(
    page({
      summary: {
        headline: "It ended with code 1 after 48s.",
        findings: [{ text: "1 of 3 tests failed.", quotes: [] }],
        shape: "tests",
        next: null,
        last: [],
      },
      tail: ["a", "b"],
    })
  );
  assert.equal(cmd?.kind, "command");
  assert.equal(cmd?.headline, "It ended with code 1 after 48s.");
  assert.deepEqual(cmd?.tail, ["a", "b"]);

  const wf = draftInput(
    page({
      run: run({ source: "workflow" }),
      graph: graph([
        step({ id: "agent:a", name: "Build", state: "failed" }),
        step({ id: "agent:b", name: "Lint", state: "passed" }),
        step({ id: "agent:c", name: "Docs", state: "failed" }),
      ]),
      steps: {
        "agent:a": {
          sentences: [],
          text: { label: "Its error", body: "boom" },
        },
        "agent:c": {
          sentences: [],
          text: { label: "What it returned", body: "not an error" },
        },
      },
    })
  );
  assert.deepEqual(wf?.agents, [
    { label: "Build", error: "boom" },
    { label: "Docs", error: null },
  ]);

  const job = draftInput(
    page({
      run: run({ source: "job" }),
      steps: {
        work: {
          sentences: [],
          text: { label: "What the job reported", body: "it broke" },
        },
      },
    })
  );
  assert.equal(job?.error, "it broke");
  assert.equal(draftInput(page({ run: run({ source: "script" }) })), null);
});

test("the touch bar keeps two in one row, the primary last", () => {
  const failed = [
    { id: "again", tone: "secondary" },
    { id: "send", tone: "primary" },
    { id: "open", tone: "secondary" },
  ];
  // The chat is the meta line's link: Open the chat gives way
  assert.deepEqual(
    footActions(failed, { openInMeta: true }).map((b) => b.id),
    ["again", "send"]
  );
  const live = [
    { id: "cancel", tone: "danger" },
    { id: "again", tone: "secondary" },
    { id: "open", tone: "primary" },
  ];
  assert.deepEqual(
    footActions(live, { openInMeta: true }).map((b) => b.id),
    ["cancel", "again"]
  );
  // Two, one of them the chat the meta line already links: it gives way
  const passed = [
    { id: "open", tone: "primary" },
    { id: "again", tone: "secondary" },
  ];
  assert.deepEqual(
    footActions(passed, { openInMeta: true }).map((b) => b.id),
    ["again"]
  );
  // A failed workflow: only "Send the failure" is left, one button, one row
  assert.deepEqual(
    footActions(
      [
        { id: "open", tone: "secondary" },
        { id: "send", tone: "primary" },
      ],
      { openInMeta: true }
    ).map((b) => b.id),
    ["send"]
  );
  // Without the meta link both stay, the primary last
  assert.deepEqual(
    footActions(passed).map((b) => b.id),
    ["again", "open"]
  );
  // "Open the chat" alone stays
  assert.deepEqual(
    footActions([{ id: "open", tone: "primary" }], { openInMeta: true }).map(
      (b) => b.id
    ),
    ["open"]
  );
  // No chat to link to: never more than two all the same
  assert.equal(footActions(live).length, 2);
});

test("run links: each kind's own pattern, nothing else", () => {
  for (const ok of [
    "command:cmd_0123456789ab",
    "job:job_0123456789ab",
    "script:sr_abc123",
    "agent:abc-123",
    "workflow:sess-1:wf_abc-1",
  ])
    assert.equal(isRunLink(ok), true, ok);
  for (const bad of [
    null,
    "",
    "command:cmd_XYZ",
    "command:cmd_0123456789ab/../x",
    "workflow:s1",
    "workflow:s1:wf_",
    "job:job_0123456789abc",
    "javascript:alert(1)",
    `agent:${"a".repeat(301)}`,
    "command:cmd_0123456789ab\n",
  ])
    assert.equal(isRunLink(bad), false, String(bad));
});

test("reportedText: the reported text, unless a sentence says the same", () => {
  const text = {
    label: "What the job reported",
    body: "Mac Studio never got this job.\n",
  };
  assert.equal(reportedText(["Mac Studio never got this job."], text), null);
  assert.equal(reportedText(["It failed."], text), text);
  assert.equal(reportedText([], { label: "x", body: "  " }), null);
  assert.equal(reportedText(["a"], null), null);
});
