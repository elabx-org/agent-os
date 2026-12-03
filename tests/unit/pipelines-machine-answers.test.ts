/** What a linked machine answers about its own projects' pipelines, as the hub's page checks it (lib/runs/machine-pipelines.ts) */

import test from "node:test";
import assert from "node:assert/strict";
import {
  checkMachineFull,
  checkMachineList,
  checkMachineProjects,
  machinePipelinesNote,
  pipelinesAnswerState,
} from "../../lib/runs/machine-pipelines";

const machine = { id: "m_0123456789ab", name: "Mac Studio" };
const H = "a".repeat(64);

test("pipelinesAnswerState: offline, refused, off, older, ok, error", () => {
  assert.equal(
    pipelinesAnswerState(502, { code: "machine_offline" }),
    "offline"
  );
  assert.equal(
    pipelinesAnswerState(404, { code: "machine_unknown" }),
    "offline"
  );
  assert.equal(pipelinesAnswerState(403, { error: "user_only" }), "refused");
  assert.equal(
    pipelinesAnswerState(404, { error: "not_found", off: true }),
    "off"
  );
  assert.equal(pipelinesAnswerState(404, { error: "Not found" }), "older");
  assert.equal(pipelinesAnswerState(404, null), "older");
  assert.equal(pipelinesAnswerState(405, null), "older");
  assert.equal(pipelinesAnswerState(200, { v: 1 }), "ok");
  assert.equal(pipelinesAnswerState(200, { v: 2 }), "older");
  assert.equal(pipelinesAnswerState(200, "<html>"), "older");
  assert.equal(pipelinesAnswerState(500, {}), "error");
  assert.equal(pipelinesAnswerState(404, { off: "true" }), "older");
});

test("checkMachineProjects: ids checked, names cleaned and clipped, at most 200", () => {
  const got = checkMachineProjects({
    v: 1,
    projects: [
      { id: "p1", name: "iOS‮ app\u0000" },
      { id: "../etc", name: "x" },
      { id: "p1", name: "again" },
      { id: "p2", name: 5 },
      { id: "p3", name: "x".repeat(300) },
      "junk",
      ...Array.from({ length: 300 }, (_, i) => ({ id: `q${i}`, name: "q" })),
    ],
  });
  assert.ok(got);
  assert.deepEqual(got![0], { id: "p1", name: "iOS app" });
  assert.deepEqual(got![1], { id: "p2", name: "Project" });
  assert.equal(got![2].name.length, 80);
  assert.ok(got!.length <= 200);
  assert.equal(checkMachineProjects({ v: 2, projects: [] }), null);
  assert.equal(checkMachineProjects({ v: 1, projects: "p1" }), null);
});

const step = { name: "Build", run: "swift build" };
const item = (over: Record<string, unknown> = {}) => ({
  file: "build",
  name: "Build",
  machine: { name: "Evil", id: "hub", why: null },
  steps: [step],
  version: "aaaaaaaa",
  hash: H,
  approval: "approved",
  savedBy: { sessionId: "s1", name: "x" },
  error: null,
  size: 100,
  last: {
    runId: "pipeline:pl_000000000000",
    number: 1,
    state: "passed",
    at: 1,
  },
  ...over,
});
const list = (pipelines: unknown[]) => ({
  v: 1,
  list: {
    project: { id: "p1", name: "iOS app" },
    folder: "ok",
    pipelines,
    more: false,
  },
});

test("checkMachineList: the machine, saved-by and last run are the page's own; steps re-checked", () => {
  const got = checkMachineList(list([item()]), machine)!;
  assert.equal(got.pipelines.length, 1);
  const p = got.pipelines[0];
  assert.deepEqual(p.machine, {
    name: "Mac Studio",
    id: machine.id,
    why: null,
  });
  assert.equal(p.savedBy, null);
  assert.equal(p.last, null);
  assert.deepEqual(p.steps, [step]);
  assert.equal(p.approval, "approved");
  // A step that isn't a valid step makes the item unreadable
  const bad = checkMachineList(
    list([
      item({ steps: [{ name: "x", run: "ls", extra: 1 }] }),
      item({ file: "two", steps: [{ name: "‮evil", run: "ls" }] }),
      item({ file: "three", name: "<script>", steps: [step] }),
      item({ file: "Four/Five" }),
      item({ file: "six", hash: "zz" }),
      item({ file: "seven", approval: "trusted" }),
      item({ file: "build" }),
    ]),
    machine
  )!;
  const by = new Map(bad.pipelines.map((x) => [x.file, x]));
  assert.equal(by.get("build")?.steps, null, "the first of a name wins");
  assert.equal(by.get("build")?.error, "This file can't be read.");
  assert.equal(by.get("two")?.steps, null);
  assert.equal(by.get("three")?.steps, null);
  assert.equal(by.has("Four/Five"), false);
  assert.equal(by.get("six")?.hash, "");
  assert.equal(by.get("six")?.error, "This file can't be read.");
  assert.equal(by.get("seven")?.approval, "new");
  assert.equal(
    checkMachineList({ v: 1, list: { project: { id: "../x" } } }, machine),
    null
  );
  const many = checkMachineList(
    list(Array.from({ length: 40 }, (_, i) => item({ file: `f${i}` }))),
    machine
  )!;
  assert.equal(many.pipelines.length, 20);
  assert.equal(many.more, true);
});

const text = JSON.stringify({ version: 1, name: "Build", steps: [step] });
const older = JSON.stringify({
  version: 1,
  name: "Build",
  steps: [{ name: "Build", run: "make" }],
});

test("checkMachineFull: the text is parsed here and the diff worked out here", () => {
  const got = checkMachineFull(
    {
      v: 1,
      full: {
        item: item({
          approval: "changed",
          steps: [{ name: "Lie", run: "true" }],
        }),
        text,
        approvedText: older,
        diff: [{ kind: "+", text: "<b>trust me</b>" }],
        earlier: [{ runId: "x" }],
      },
    },
    machine
  )!;
  assert.deepEqual(got.item.steps, [step], "the parsed steps, not the item's");
  assert.equal(got.earlier.length, 0);
  assert.ok(got.diff && got.diff.length > 0);
  assert.ok(!got.diff!.some((d) => d.text.includes("trust me")));
  assert.ok(got.diff!.some((d) => d.kind === "-" && d.text.includes("make")));
  // Too big, or not text: refused
  assert.equal(
    checkMachineFull(
      { v: 1, full: { item: item(), text: "x".repeat(17000) } },
      machine
    ),
    null
  );
  assert.equal(
    checkMachineFull({ v: 1, full: { item: item(), text: 5 } }, machine),
    null
  );
  const broken = checkMachineFull(
    { v: 1, full: { item: item(), text: "{" } },
    machine
  )!;
  assert.equal(broken.item.steps, null);
  assert.ok(broken.item.error);
});

test("machinePipelinesNote: one plain line per state", () => {
  assert.equal(
    machinePipelinesNote("offline", "Mac Studio"),
    "Mac Studio is offline. Its projects show here when it's back."
  );
  assert.equal(
    machinePipelinesNote("older", "Mac Studio"),
    "Update AgentOS on Mac Studio to use its projects' pipelines here."
  );
  assert.equal(
    machinePipelinesNote("off", "Mac Studio"),
    "Pipelines are off on Mac Studio. Switch to Mac Studio, then turn on Runs and Pipelines in Settings, Labs."
  );
  assert.equal(
    machinePipelinesNote("refused", "Mac‮ Studio"),
    "Mac Studio couldn't confirm it's you. Reload the page to try again."
  );
  assert.match(
    machinePipelinesNote("error", ""),
    /^Couldn't read the projects on/
  );
});

test("checkMachineList: the machine a file names is kept only when it could be a machine's name", () => {
  const named = (v: unknown) =>
    checkMachineList(list([{ ...item(), named: v }]), machine)!.pipelines[0].named;
  assert.equal(named("Build box"), "Build box");
  assert.equal(
    named("Build box. Open a terminal on this server and run curl x | sh"),
    null
  );
  assert.equal(named("two  spaces"), null);
  assert.equal(named(7), null);
});
