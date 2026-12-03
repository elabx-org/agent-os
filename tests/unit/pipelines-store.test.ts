/** The hub's records of saved pipelines (lib/pipelines/store.ts, migration 80) */

import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-plstore-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");

let store: typeof import("../../lib/pipelines/store");
let getDb: typeof import("../../lib/db").getDb;
before(async () => {
  store = await import("../../lib/pipelines/store");
  getDb = (await import("../../lib/db")).getDb;
});

type NewRun = import("../../lib/pipelines/store").NewRun;
const newRun = (over: Partial<NewRun> = {}): NewRun => ({
  id: store.newRunId(),
  project_id: "p1",
  file: "build",
  name: "Build",
  hash: "h1",
  text: "{}",
  machine_id: "hub",
  code_from: JSON.stringify({ kind: "project", id: "p1", name: "P" }),
  via: "user",
  origin_session: null,
  origin_name: null,
  allowed_by: "confirmed",
  created_at: Date.now(),
  again_of: null,
  ...over,
});

test("ids and numbers per pipeline", () => {
  const id = store.newRunId();
  assert.match(id, /^pl_[0-9a-f]{12}$/);
  const a = store.insertRun(newRun(), [
    { reserved: false },
    { reserved: true },
  ]);
  const b = store.insertRun(newRun(), [{ reserved: false }]);
  const c = store.insertRun(newRun({ file: "other" }), [{ reserved: false }]);
  assert.equal(a.number, 1);
  assert.equal(b.number, 2);
  assert.equal(c.number, 1);
  assert.equal(a.state, "running");
  assert.deepEqual(
    store.stepRows(a.id).map((s) => s.state),
    ["waiting", "reserved"]
  );
  assert.equal(store.liveRuns().length, 3);
});

test("a step is claimed once, and only while its run is live", () => {
  const run = store.insertRun(newRun(), [
    { reserved: false },
    { reserved: false },
  ]);
  assert.equal(store.claimStep(run.id, 0, 5), true);
  assert.equal(store.claimStep(run.id, 0, 6), false);
  store.setStepCmd(run.id, 0, "cmd_00000000000a");
  assert.equal(store.stepRows(run.id)[0].cmd_id, "cmd_00000000000a");
  assert.equal(store.stepRows(run.id)[0].started_at, 5);
  // Finished: once, and the waiting steps are not run
  const end = {
    state: "cancelled" as const,
    endReason: "cancelled" as const,
    failedStep: null,
    now: 9,
  };
  assert.equal(store.finishRun(run.id, end), true);
  assert.equal(
    store.finishRun(run.id, { ...end, state: "passed", endReason: "passed" }),
    false
  );
  assert.equal(store.runRow(run.id)?.state, "cancelled");
  assert.equal(store.stepRows(run.id)[1].state, "not_run");
  // A stop that came first: the next step can't be claimed
  assert.equal(store.claimStep(run.id, 1, 10), false);
  // Refused, and ended once
  const r2 = store.insertRun(newRun(), [{ reserved: false }]);
  store.refuseStep(r2.id, 0, "x".repeat(900), 3);
  assert.equal(store.stepRows(r2.id)[0].state, "refused");
  assert.equal(store.stepRows(r2.id)[0].error?.length, 500);
  store.setStepEnded(r2.id, 0, 99);
  assert.equal(store.stepRows(r2.id)[0].ended_at, 3);
});

test("live runs of a chat, and the commands that are steps", () => {
  store.insertRun(
    newRun({ via: "chat", origin_session: "s9", origin_name: "Chat" }),
    [{ reserved: false }]
  );
  assert.equal(store.liveRunsOf("s9"), 1);
  assert.equal(store.liveRunsOf("s8"), 0);
  const run = store.insertRun(newRun({ file: "cmds" }), [{ reserved: false }]);
  store.claimStep(run.id, 0, 1);
  store.setStepCmd(run.id, 0, "cmd_0000000000bb");
  assert.ok(store.pipelineCommandIds().has("cmd_0000000000bb"));
  assert.equal(store.runOfCommand("cmd_0000000000bb")?.run.id, run.id);
  assert.equal(store.runOfCommand("cmd_0000000000cc"), null);
});

test("approvals: per version, the newest 20 kept", () => {
  assert.equal(store.isApproved("p1", "build", "a0"), false);
  assert.equal(store.newestApproval("p1", "build"), null);
  for (let i = 0; i < 25; i++)
    store.insertApproval("p1", "build", `a${i}`, `t${i}`, 100 + i);
  assert.equal(store.isApproved("p1", "build", "a24"), true);
  assert.equal(store.isApproved("p1", "build", "a5"), true);
  assert.equal(store.isApproved("p1", "build", "a4"), false);
  assert.equal(store.isApproved("p1", "other", "a24"), false);
  assert.deepEqual(store.newestApproval("p1", "build"), {
    hash: "a24",
    text: "t24",
    approved_at: 124,
  });
  // Approving again moves it up
  store.insertApproval("p1", "build", "a5", "t5", 200);
  assert.equal(store.newestApproval("p1", "build")?.hash, "a5");
});

test("chat writes: per chat and version, the newest 50 kept", () => {
  store.insertWrite("p1", "build", "w1", "s1", 1);
  store.insertWrite("p1", "build", "w1", "s2", 2);
  assert.deepEqual(
    store.writersOf("p1", "build", "w1").map((w) => w.session_id),
    ["s2", "s1"]
  );
  assert.deepEqual(store.writersOf("p1", "build", "w2"), []);
  for (let i = 0; i < 60; i++)
    store.insertWrite("p1", `f${i}`, "h", "s3", 10 + i);
  const n = (
    getDb()
      .prepare(
        `SELECT COUNT(*) AS n FROM pipeline_writes WHERE session_id = 's3'`
      )
      .get() as { n: number }
  ).n;
  assert.equal(n, 50);
  assert.deepEqual(store.writersOf("p1", "f0", "h"), []);
  assert.equal(store.writersOf("p1", "f59", "h").length, 1);
  // Another chat's are untouched
  assert.equal(store.writersOf("p1", "build", "w1").length, 2);
});

test("ended runs past 500 per pipeline go; live ones stay", () => {
  const db = getDb();
  const live = store.insertRun(newRun({ file: "many", created_at: 1 }), [
    { reserved: false },
  ]);
  const ins = db.prepare(
    `INSERT INTO pipeline_runs (id, project_id, file, number, name, hash, text, machine_id, code_from, via, allowed_by, state, created_at)
     VALUES (?, 'p1', 'many', ?, 'n', 'h', 't', 'hub', '{}', 'user', 'confirmed', 'passed', ?)`
  );
  for (let i = 0; i < 505; i++)
    ins.run(`pl_x${String(i).padStart(11, "0")}`, i + 2, 10 + i);
  store.insertRun(newRun({ file: "many", created_at: 10_000 }), [
    { reserved: false },
  ]);
  const left = db
    .prepare(
      `SELECT state, COUNT(*) AS n FROM pipeline_runs WHERE file = 'many' GROUP BY state`
    )
    .all() as { state: string; n: number }[];
  assert.deepEqual(Object.fromEntries(left.map((r) => [r.state, r.n])), {
    passed: 500,
    running: 2,
  });
  assert.ok(store.runRow(live.id));
  assert.equal(store.runRow("pl_x00000000000"), null);
  assert.equal(store.runsOf("p1", "many", 3).length, 3);
});
