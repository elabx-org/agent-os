/**
 * The new pipeline step kinds, the pure parts (lib/pipelines/format.ts and
 * lib/pipelines/extra-steps.ts): an agent step, an approve step,
 * screenshots in each fold pose, and a step's test report. Each is checked
 * field by field, written back in one order, part of the hashed bytes (so a
 * change needs approval again), and sent to a machine only as a wire the
 * machine checks again. Also the editor's form, and the run page's facts.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cleanPipelineInput,
  hasCommandSteps,
  parsePipeline,
  serializePipeline,
  stepKind,
} from "../../lib/pipelines/format";
import {
  AGENT_COMMAND,
  APPROVE_WORDS,
  POSES_COMMAND,
  POSE_WORDS,
  agentOfTask,
  agentPrompt,
  agentWireOf,
  approveUntil,
  cleanAgentWire,
  cleanPoseWire,
  extraStepWords,
  poseKeep,
  poseWireOf,
  posesOf,
  posesOfTask,
  reportAskOf,
  reportOfTask,
  samePoseStep,
  stepTask,
  unsettablePoses,
} from "../../lib/pipelines/extra-steps";
import {
  AGENT_TASK_MAX,
  HOURS_MAX,
  PIPELINE_REFUSALS as R,
  QUESTION_MAX,
  type PipelineDef,
} from "../../lib/pipelines/types";
import {
  formProblems,
  fromForm,
  newStep,
  stepFacts,
  toForm,
  FORM_WORDS,
} from "../../lib/pipelines/screen";

const RUN = "pl_000000000001";

const def = (steps: unknown[]): Record<string, unknown> => ({
  version: 1,
  name: "Extras",
  steps,
});
const passes = (value: unknown): PipelineDef => {
  const r = cleanPipelineInput(value);
  assert.equal(r.ok, true, r.ok ? "" : `${r.field}: ${r.error}`);
  return (r as { def: PipelineDef }).def;
};
const fails = (step: unknown, error: string | RegExp) => {
  const r = cleanPipelineInput(def([step]));
  assert.equal(r.ok, false, JSON.stringify(step).slice(0, 200));
  if (r.ok) return;
  if (typeof error === "string") assert.equal(r.error, error);
  else assert.match(r.error, error);
};
const hash = (d: PipelineDef) =>
  createHash("sha256").update(serializePipeline(d), "utf8").digest("hex");

// ---- the file ----

test("an agent step: its task, minutes, keep going, keep and report", () => {
  const d = passes(
    def([
      {
        name: "Fix",
        agent: "Fix the failing tests.\nSay what you changed.",
        minutes: 20,
        keepGoing: true,
        keep: ["notes.md"],
        report: "test-results/**/*.xml",
      },
    ])
  );
  const s = d.steps[0];
  assert.equal(stepKind(s), "agent");
  assert.equal(s.agent, "Fix the failing tests.\nSay what you changed.");
  assert.equal(s.minutes, 20);
  assert.equal(s.report, "test-results/**/*.xml");
  // It runs something: a pipeline of agent steps alone can run
  assert.ok(hasCommandSteps(d));
  const text = serializePipeline(d);
  assert.deepEqual(parsePipeline(text), { ok: true, def: d });
  assert.match(
    text,
    /"agent": "Fix the failing tests\.\\nSay what you changed\."/
  );
});

test("an agent step's task: plain, not blank, not too long", () => {
  fails({ name: "A", agent: "" }, R.agent_text);
  fails({ name: "A", agent: "   " }, R.agent_text);
  fails({ name: "A", agent: " padded" }, R.agent_text);
  fails({ name: "A", agent: "x".repeat(AGENT_TASK_MAX + 1) }, R.agent_text);
  fails({ name: "A", agent: "bell\u0007" }, R.agent_text);
  fails({ name: "A", agent: "hidden​word" }, R.agent_text);
  fails({ name: "A", agent: 7 }, R.agent_text);
  passes(def([{ name: "A", agent: "x".repeat(AGENT_TASK_MAX) }]));
  // Only its own keys
  fails({ name: "A", agent: "Do it", hours: 2 }, /hours/);
  fails({ name: "A", agent: "Do it", uses: "screenshots" }, R.one_kind);
});

test("an approve step: its question and hours, defaults left out", () => {
  const d = passes(
    def([
      { name: "Ship", approve: "Send it to TestFlight?", hours: 4 },
      { name: "Again", approve: "Go on?", hours: 24 },
    ])
  );
  assert.equal(stepKind(d.steps[0]), "approve");
  assert.equal(d.steps[0].hours, 4);
  // 24 is the default: written without it
  assert.equal(d.steps[1].hours, undefined);
  assert.ok(!serializePipeline(d).includes('"hours": 24'));
  // Nothing in it runs: an approve step alone can't make a run
  assert.equal(hasCommandSteps(d), false);
  fails({ name: "Q", approve: "" }, R.approve_text);
  fails({ name: "Q", approve: "two\nlines" }, R.approve_text);
  fails({ name: "Q", approve: "x".repeat(QUESTION_MAX + 1) }, R.approve_text);
  fails({ name: "Q", approve: "Go?", hours: 0 }, R.hours);
  fails({ name: "Q", approve: "Go?", hours: HOURS_MAX + 1 }, R.hours);
  fails({ name: "Q", approve: "Go?", hours: 1.5 }, R.hours);
  fails({ name: "Q", approve: "Go?", minutes: 5 }, /minutes/);
  fails({ name: "Q", approve: "Go?", report: "a.xml" }, /report/);
  // hours belongs to an approve step only
  fails({ name: "C", run: "make", hours: 2 }, /hours/);
});

test("screenshots in each pose: a list or all, an app or a link", () => {
  const d = passes(
    def([
      {
        name: "Poses",
        screenshots: { app: "com.example.App", poses: ["open", "closed"] },
      },
      { name: "All", screenshots: { poses: "all" } },
      {
        name: "Link",
        screenshots: { scheme: "myapp://home", poses: ["book"] },
      },
    ])
  );
  assert.equal(stepKind(d.steps[0]), "poses");
  assert.deepEqual(posesOf(d.steps[0].screenshots!), ["open", "closed"]);
  // "all": every pose AgentOS can set, in fold order
  assert.deepEqual(posesOf(d.steps[1].screenshots!), [
    "closed",
    "open",
    "book",
  ]);
  assert.deepEqual(parsePipeline(serializePipeline(d)), { ok: true, def: d });
  fails({ name: "P", screenshots: [] }, R.poses_object);
  fails({ name: "P", screenshots: { poses: [] } }, R.poses_list);
  fails({ name: "P", screenshots: { poses: ["upside"] } }, R.poses_list);
  fails({ name: "P", screenshots: { poses: ["open", "open"] } }, R.poses_list);
  fails(
    { name: "P", screenshots: { poses: "all", app: "not a bundle" } },
    R.poses_app
  );
  fails(
    {
      name: "P",
      screenshots: { poses: "all", app: "com.a.B", scheme: "myapp://x" },
    },
    R.poses_both
  );
  fails({ name: "P", screenshots: { poses: "all", extra: 1 } }, /extra/);
  fails({ name: "P", screenshots: { poses: "all" }, minutes: 3 }, /minutes/);
  // A tabletop pose is a valid file, which AgentOS says it can't set yet
  const t = passes(
    def([{ name: "T", screenshots: { poses: ["tabletop", "open"] } }])
  );
  assert.deepEqual(unsettablePoses(t.steps[0].screenshots!), ["tabletop"]);
  assert.match(
    POSE_WORDS.cant_set(["tabletop"]),
    /can't put a simulator in tabletop/
  );
  assert.equal(
    poseWireOf(t.steps[0], { id: RUN, idx: 0, chat: false, title: "x" }),
    null
  );
});

test("a report: a path or pattern inside the code", () => {
  passes(def([{ name: "T", run: "npm test", report: "junit.xml" }]));
  passes(def([{ name: "T", run: "npm test", report: "out/**/TEST-*.xml" }]));
  for (const bad of [
    "/etc/passwd",
    "../up.xml",
    "a/../../b.xml",
    "~/x.xml",
    ".git/config",
    "a/**b/c.xml",
    "",
    " a.xml",
    "a\\b.xml",
    "x".repeat(201),
  ])
    fails({ name: "T", run: "npm test", report: bad }, R.report);
  // Never on a simulator step
  fails({ name: "S", uses: "screenshots", report: "a.xml" }, R.reserved_extra);
});

test("one kind per step", () => {
  fails({ name: "X", run: "make", agent: "Do it" }, R.one_kind);
  fails({ name: "X", approve: "Go?", agent: "Do it" }, R.one_kind);
  fails(
    { name: "X", approve: "Go?", screenshots: { poses: "all" } },
    R.one_kind
  );
  fails({ name: "X", run: "make", uses: "screenshots" }, R.run_or_uses);
});

test("every new field is part of the hashed bytes: a change needs approval again", () => {
  const base = passes(
    def([
      { name: "Fix", agent: "Fix the tests.", report: "junit.xml" },
      { name: "Ship", approve: "Ship it?", hours: 4 },
      { name: "Poses", screenshots: { poses: ["open"] } },
    ])
  );
  const h = hash(base);
  const changed = (patch: (d: PipelineDef) => void) => {
    const d = structuredClone(base);
    patch(d);
    // Parsed back from its own bytes, the change is still there
    const round = parsePipeline(serializePipeline(d));
    assert.ok(round.ok);
    assert.notEqual(hash(d), h);
  };
  changed((d) => (d.steps[0].agent = "Fix the tests and push."));
  changed((d) => (d.steps[0].report = "other.xml"));
  changed((d) => (d.steps[0].minutes = 45));
  changed((d) => (d.steps[1].approve = "Ship it now?"));
  changed((d) => (d.steps[1].hours = 1));
  changed((d) => (d.steps[2].screenshots = { poses: ["open", "book"] }));
  changed(
    (d) => (d.steps[2].screenshots = { poses: ["open"], app: "com.a.B" })
  );
  // The same steps written by hand in another key order hash the same once saved
  const again = passes(
    JSON.parse(
      JSON.stringify({
        steps: [
          { report: "junit.xml", agent: "Fix the tests.", name: "Fix" },
          { hours: 4, approve: "Ship it?", name: "Ship" },
          { screenshots: { poses: ["open"] }, name: "Poses" },
        ],
        name: "Extras",
        version: 1,
      })
    )
  );
  assert.equal(hash(again), h);
});

// ---- what the hub sends, what the machine checks ----

test("an agent wire: the step's task, checked again on the machine", () => {
  const d = passes(def([{ name: "Fix", agent: "Fix the tests." }]));
  const w = agentWireOf(d.steps[0], {
    id: RUN,
    idx: 0,
    chat: true,
    title: "Extras #1 · Fix",
  })!;
  assert.deepEqual(cleanAgentWire(JSON.parse(JSON.stringify(w))), w);
  assert.equal(cleanAgentWire({ ...w, extra: 1 }), null);
  assert.equal(cleanAgentWire({ ...w, run: "nope" }), null);
  assert.equal(cleanAgentWire({ ...w, task: "" }), null);
  assert.equal(cleanAgentWire({ ...w, idx: 99 }), null);
  assert.equal(cleanAgentWire({ ...w, v: 2 }), null);
  const prompt = agentPrompt(w, "its server");
  assert.ok(prompt.includes("Fix the tests."));
  assert.match(prompt, /Your last message is the step's answer/);
  // Through the row's task JSON and back
  const task = stepTask({ agent: w, report: "auto" });
  assert.deepEqual(agentOfTask(task), w);
  assert.equal(reportOfTask(task), "auto");
  assert.equal(posesOfTask(task), null);
  assert.equal(stepTask({}), "");
  assert.equal(reportOfTask(""), null);
  // A command step's report ask: its own, else the usual places
  assert.equal(reportAskOf({ name: "T", run: "x" }), "auto");
  assert.equal(reportAskOf({ name: "T", run: "x", report: "a.xml" }), "a.xml");
  assert.equal(reportAskOf({ name: "Q", approve: "Go?" }), null);
});

test("a pose wire: named pictures kept, checked again on the machine", () => {
  const d = passes(
    def([
      {
        name: "Poses",
        screenshots: { app: "com.example.App", poses: "all" },
      },
    ])
  );
  const w = poseWireOf(d.steps[0], {
    id: RUN,
    idx: 2,
    chat: false,
    title: "Extras #1",
  })!;
  assert.deepEqual(w.poses, ["closed", "open", "book"]);
  assert.equal(w.bundle_id, "com.example.App");
  assert.deepEqual(poseKeep(w), [
    ".agentos-screenshots/step-3/01-closed.png",
    ".agentos-screenshots/step-3/02-open.png",
    ".agentos-screenshots/step-3/03-book.png",
  ]);
  assert.deepEqual(cleanPoseWire(JSON.parse(JSON.stringify(w))), w);
  assert.equal(cleanPoseWire({ ...w, poses: ["tabletop"] }), null);
  assert.equal(cleanPoseWire({ ...w, poses: [] }), null);
  assert.equal(cleanPoseWire({ ...w, bundle_id: "x y" }), null);
  assert.equal(cleanPoseWire({ ...w, open_url: "myapp://x" }), null);
  assert.ok(samePoseStep(w, d.steps[0]));
  assert.ok(!samePoseStep({ ...w, poses: ["open"] }, d.steps[0]));
  assert.deepEqual(posesOfTask(stepTask({ poses: w })), w);
});

test("an approve step waits its hours, then says so plainly", () => {
  const s = { name: "Q", approve: "Go?" };
  assert.equal(approveUntil(1000, s), 1000 + 24 * 3_600_000);
  assert.equal(approveUntil(1000, { ...s, hours: 2 }), 1000 + 2 * 3_600_000);
  assert.equal(APPROVE_WORDS.rejected, "You rejected it");
  assert.equal(APPROVE_WORDS.timeout, "Nobody answered in time");
  assert.match(
    extraStepWords(s),
    /If nobody answers in 24 hours, the run fails/
  );
  assert.match(
    extraStepWords({ name: "P", screenshots: { poses: "all" } }),
    /in each pose: closed, open and book/
  );
  // The fixed commands an older machine would run: they fail, saying why
  assert.match(AGENT_COMMAND, /Update AgentOS[^"]*" >&2; exit 3$/);
  assert.match(POSES_COMMAND, /Update AgentOS[^"]*" >&2; exit 3$/);
});

// ---- the editor and the file view ----

test("the editor: an agent and an approve step round-trip, plain problems", () => {
  const d = passes(
    def([
      { name: "Build", run: "make", report: "junit.xml" },
      { name: "Fix", agent: "Fix it.", minutes: 20 },
      { name: "Ship", approve: "Ship it?", hours: 4 },
      { name: "Poses", screenshots: { poses: ["open"] } },
    ])
  );
  const form = toForm(d);
  assert.deepEqual(
    form.steps.map((s) => s.kind),
    ["command", "agent", "approve", "poses"]
  );
  assert.deepEqual(formProblems(form), {});
  assert.equal(serializePipeline(fromForm(form)), serializePipeline(d));
  const empty = {
    ...form,
    steps: [
      { ...newStep("agent"), name: "A" },
      { ...newStep("approve"), name: "B" },
      { ...newStep("command"), name: "C", run: "make", report: "../x.xml" },
    ],
  };
  const problems = formProblems(empty);
  assert.equal(problems["steps.0.agent"], FORM_WORDS.task_missing);
  assert.equal(problems["steps.1.approve"], FORM_WORDS.question_missing);
  assert.equal(problems["steps.2.report"], FORM_WORDS.report);
  const long = {
    ...form,
    steps: [{ ...newStep("approve"), name: "B", question: "two\nlines" }],
  };
  assert.equal(formProblems(long)["steps.0.approve"], FORM_WORDS.question_bad);
});

test("the file view: each kind's words, its task or question shown as text", () => {
  const agent = stepFacts({ name: "Fix", agent: "Fix it.", report: "a.xml" });
  assert.equal(agent.kind, "agent");
  assert.equal(agent.command, null);
  assert.equal(agent.text, "Fix it.");
  assert.equal(agent.report, "a.xml");
  assert.equal(agent.limit, "30 minutes limit");
  const approve = stepFacts({ name: "Q", approve: "Go?" });
  assert.equal(approve.text, "Go?");
  assert.match(approve.note ?? "", /approve or reject/);
  const poses = stepFacts({ name: "P", screenshots: { poses: ["open"] } });
  assert.equal(poses.kind, "poses");
  assert.match(poses.note ?? "", /in each pose: open/);
  assert.equal(stepFacts({ name: "B", run: "make" }).text, null);
});
