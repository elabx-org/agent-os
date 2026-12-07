/**
 * The Pipelines screens' words and form (lib/pipelines/screen.ts): the
 * approval words, the machine and row lines, a step's facts, what the
 * confirmation says for approved, unapproved and "again", and the editor's
 * form to and from a definition, with moving and removing steps.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanPipelineInput,
  serializePipeline,
} from "../../lib/pipelines/format";
import {
  approvalWords,
  canRun,
  ownerProblem,
  sameLooking,
  trimCommand,
  whyNotWords,
  cantReadWords,
  confirmText,
  diffText,
  formProblems,
  fromForm,
  keepWords,
  limitOptions,
  limitShortText,
  machineLine,
  moveStep,
  newStep,
  removeStep,
  rowLine,
  stepFacts,
  toForm,
} from "../../lib/pipelines/screen";
import {
  PIPELINE_REFUSALS as R,
  type PipelineDef,
  type PipelineListItem,
} from "../../lib/pipelines/types";

const item = (over: Partial<PipelineListItem> = {}): PipelineListItem => ({
  file: "ios-build",
  name: "iOS build",
  machine: { name: "Mac Studio", id: "m_1", why: null },
  steps: [
    { name: "Build", run: "xcodebuild" },
    { name: "Pictures", uses: "screenshots" },
  ],
  version: "3f9c2ab1",
  hash: "3f9c2ab1".padEnd(64, "0"),
  approval: "approved",
  savedBy: null,
  error: null,
  size: 100,
  last: null,
  ...over,
});

test("approval words for every state, and a file that can't be read", () => {
  assert.equal(approvalWords(item()), "Approved");
  assert.equal(
    approvalWords(item({ approval: "changed" })),
    "Changed since you approved it"
  );
  assert.equal(
    approvalWords(
      item({ approval: "chat", savedBy: { sessionId: "s", name: "Fix it" } })
    ),
    "Saved by Fix it. Not approved yet."
  );
  assert.equal(approvalWords(item({ approval: "new" })), "Not approved yet");
  assert.equal(
    approvalWords(item({ error: R.bad_json })),
    "Can't be read: it isn't written the way AgentOS expects."
  );
  assert.equal(cantReadWords(R.unreadable), "Can't be read");
  // The file format's own words never reach the owner
  for (const error of [
    R.bad_json,
    R.not_object,
    R.version,
    R.unknown_key("x"),
    R.unknown_step_key("y"),
    R.step_object,
    R.run_or_uses,
    R.neither,
    R.uses_unknown,
    R.reserved_extra,
    R.keep_going,
    R.too_big,
  ]) {
    const words = cantReadWords(error);
    assert.ok(!/json|"|\bbytes\b|keepGoing|\buses\b/i.test(words), words);
    assert.equal(ownerProblem(error) === error, error === R.too_big);
  }
  // A plain sentence about a field stays as it is
  assert.equal(ownerProblem(R.minutes), R.minutes);
});

test("machine and row lines", () => {
  assert.equal(
    machineLine({ id: "m_1", name: "Mac Studio" }),
    "Runs on Mac Studio"
  );
  assert.equal(
    machineLine({ id: "hub", name: "Unraid" }),
    "Runs on this server, where the project is"
  );
  assert.equal(rowLine(item()), "Mac Studio · 2 steps · Approved");
  assert.equal(
    rowLine(item({ machine: { id: "hub", name: "Unraid", why: null } })),
    "This server · 2 steps · Approved"
  );
  assert.equal(
    rowLine(item({ steps: null, name: null, error: R.too_big })),
    `Can't be read: a pipeline file is at most 16 KB.`
  );
  // When it can't run, the row says why where the approval was
  assert.equal(
    rowLine(item({ steps: [{ name: "P", uses: "screenshots" }] })),
    "Mac Studio · 1 step · No command steps yet"
  );
  assert.equal(
    rowLine(
      item({
        machine: {
          id: null,
          name: "Build box",
          why: R.no_machine("Build box"),
        },
      })
    ),
    "Build box · 2 steps · Build box isn't linked"
  );
  assert.equal(
    rowLine(
      item({ machine: { id: "m_1", name: "Mac Studio", why: "Offline" } })
    ),
    "Mac Studio · 2 steps · Can't run there now"
  );
  assert.equal(whyNotWords(item()), null);
  assert.equal(canRun(item()), true);
  assert.equal(
    canRun(item({ steps: [{ name: "P", uses: "screenshots" }] })),
    false
  );
  assert.equal(canRun(item({ error: R.bad_json })), false);
  assert.equal(
    canRun(item({ machine: { id: null, name: "X", why: R.no_machine("X") } })),
    false
  );
});

test("a step's facts", () => {
  assert.deepEqual(stepFacts({ name: "Build", run: "make" }), {
    name: "Build",
    kind: "command",
    command: "make",
    limit: "30 minutes limit",
    keepGoing: false,
    keep: [],
    note: null,
    text: null,
    report: null,
  });
  const long = stepFacts({
    name: "Tests",
    run: "make test",
    minutes: 120,
    keepGoing: true,
    keep: ["a", "b", "c"],
  });
  assert.equal(long.limit, "2 hours limit");
  assert.equal(long.keepGoing, true);
  assert.equal(keepWords(long.keep), "Keeps a, b and c");
  assert.equal(keepWords(["one"]), "Keeps one");
  assert.equal(keepWords([]), null);
  const reserved = stepFacts({ name: "Install", uses: "install-in-simulator" });
  assert.equal(reserved.kind, "install-in-simulator");
  assert.equal(reserved.command, null);
  assert.equal(
    reserved.note,
    "It names only its kind, so nothing runs for it. Add its fields to run it."
  );
});

test("the confirmation for approved, not approved and again", () => {
  const base = {
    name: "iOS build",
    machine: "Mac Studio",
    codeName: "feather",
    approved: true,
    again: null,
  };
  const a = confirmText(base);
  assert.equal(a.title, "Run iOS build?");
  assert.equal(
    a.body,
    "On Mac Studio, with feather's code as it is now, unsaved changes included. The code is copied once, and every step works in that one copy, so each step sees what the steps before it made."
  );
  assert.equal(a.approval, null);
  assert.equal(a.again, null);
  assert.equal(a.button, "Run");
  const b = confirmText({ ...base, approved: false });
  assert.equal(
    b.approval,
    "You haven't approved this version yet. Running it approves it."
  );
  assert.equal(b.button, "Approve and run");
  // Changed since approved, or saved by a chat: the confirmation says which
  const changed = confirmText({ ...base, approved: false, state: "changed" });
  assert.match(changed.approval!, /^This changed since you approved it\./);
  assert.equal(changed.button, "Approve and run");
  assert.match(changed.approval!, /Look at what changed above\./);
  // With no list of changes to point at, it never says "above"
  const bare = confirmText({
    ...base,
    approved: false,
    state: "changed",
    noChangeList: true,
  });
  assert.doesNotMatch(bare.approval!, /above/);
  assert.match(bare.approval!, /Check each step before you run it\./);
  const chat = confirmText({
    ...base,
    approved: false,
    state: "chat",
    savedBy: "Fix the toolbar",
  });
  assert.equal(
    chat.approval,
    "Fix the toolbar saved this version. You haven't approved it yet. Running it approves it."
  );
  const c = confirmText({ ...base, again: { number: 4, version: "3f9c2ab1" } });
  assert.equal(c.title, "Run iOS build again?");
  assert.equal(c.again, "The same version as #4 (Version 3f9c2ab1).");
  for (const t of [a, b, c, changed, chat])
    for (const s of Object.values(t)) assert.ok(!String(s).includes("—"));
});

test("form and definition round trip, to the same canonical text", () => {
  const def: PipelineDef = {
    version: 1,
    name: "iOS build and check",
    machine: "Mac Studio",
    steps: [
      {
        name: "Build",
        run: "xcodebuild build",
        minutes: 60,
        keep: ["build/App.app"],
      },
      { name: "Tests", run: "xcodebuild test", keepGoing: true },
      { name: "Install", uses: "install-in-simulator" },
      { name: "Lint", run: "swiftlint" },
    ],
  };
  const back = fromForm(toForm(def));
  assert.deepEqual(back, def);
  const clean = cleanPipelineInput(back);
  assert.ok(clean.ok);
  if (clean.ok)
    assert.equal(serializePipeline(clean.def), serializePipeline(def));
  // This server: no machine key
  const here = fromForm({ ...toForm(def), machine: null });
  assert.equal("machine" in here, false);
  // Names are trimmed
  const form = toForm(null);
  form.name = "  Build  ";
  form.steps[0] = { ...form.steps[0], name: " One ", run: "echo" };
  assert.equal(fromForm(form).name, "Build");
  assert.equal(fromForm(form).steps[0].name, "One");
  assert.deepEqual(formProblems(form), {});
});

test("the form's problems, by field", () => {
  const form = toForm(null);
  const p = formProblems(form);
  assert.equal(p.name, R.name_missing);
  assert.equal(p["steps.0.name"], "A step needs a name.");
  assert.ok(p["steps.0.run"]);
  form.name = "Ok";
  form.steps = [
    { ...newStep(), name: "Bad‮", run: "echo" },
    { ...newStep(), name: "Keep", run: "echo", keepText: "../out" },
    { ...newStep(), name: "Shots", kind: "screenshots" },
  ];
  const q = formProblems(form);
  assert.equal(q.name, undefined);
  assert.ok(q["steps.0.name"]);
  assert.equal(q["steps.0.run"], undefined);
  assert.ok(q["steps.1.keep"]);
  assert.equal(q["steps.2.run"], undefined);
  assert.equal(formProblems({ ...form, steps: [] }).steps, R.steps_missing);
});

test("moving and removing steps", () => {
  assert.deepEqual(moveStep(["a", "b", "c"], 0, 1), ["b", "a", "c"]);
  assert.deepEqual(moveStep(["a", "b", "c"], 2, -1), ["a", "c", "b"]);
  assert.deepEqual(moveStep(["a", "b", "c"], 0, -1), ["a", "b", "c"]);
  assert.deepEqual(moveStep(["a", "b", "c"], 2, 1), ["a", "b", "c"]);
  assert.deepEqual(removeStep(["a", "b", "c"], 1), ["a", "c"]);
  assert.deepEqual(limitOptions(30), [10, 30, 60, 180]);
  assert.deepEqual(limitOptions(45), [10, 30, 45, 60, 180]);
  assert.deepEqual([10, 45, 60, 180].map(limitShortText), [
    "10 min",
    "45 min",
    "1 hour",
    "3 hours",
  ]);
  assert.equal(diffText({ kind: "+", text: "x" }), "+ x");
  assert.equal(diffText({ kind: "-", text: "x" }), "- x");
  assert.equal(diffText({ kind: " ", text: "x" }), "  x");
});

test("the editor drops empty lines at a command's ends", () => {
  assert.equal(
    trimCommand("\n\n  \nmake\n\nmake test\n\n  \n"),
    "make\n\nmake test"
  );
  assert.equal(trimCommand("make"), "make");
  const form = toForm(null);
  form.name = "Build";
  form.steps[0].name = "Build";
  form.steps[0].run = "make\n";
  assert.deepEqual(formProblems(form), {});
  assert.equal(fromForm(form).steps[0].run, "make");
});

test("pipelines whose names look the same are told apart by their file", () => {
  const all = [
    { file: "lint", name: "Lint" },
    { file: "lint-2", name: "lint " },
    { file: "build", name: "Build" },
  ];
  assert.equal(sameLooking(all[0], all), true);
  assert.equal(sameLooking(all[1], all), true);
  assert.equal(sameLooking(all[2], all), false);
  assert.equal(
    sameLooking({ file: "a", name: "A\u200B" }, [{ file: "b", name: "a" }]),
    true
  );
});
