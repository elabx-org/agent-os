/**
 * Saved pipelines on the hub (lib/pipelines/hub.ts) with real short
 * commands on this server itself: steps run in order as ordinary command
 * runs, a failure stops the rest (keep going doesn't), Stop, the switch,
 * Run again from the stored text, the chat rules, a refused step, and the
 * flag going off mid-run.
 */

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-plhub-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
const work = path.join(tmp, "work");
fs.mkdirSync(work, { recursive: true });

type Hub = typeof import("../../lib/pipelines/hub");
let pl: Hub;
let cmd: typeof import("../../lib/commands/hub");
let store: typeof import("../../lib/pipelines/store");
let setFlags: (f: Record<string, boolean>) => void;
let setCommandsHere: (on: boolean) => void;
let db: import("better-sqlite3").Database;
let R: typeof import("../../lib/pipelines/types").PIPELINE_REFUSALS;

const ctx = {
  hub: { id: "hub", name: "This server" },
  projectNames: new Map([["p1", "proj"]]),
};

before(async () => {
  const flags = await import("../../lib/flags");
  setFlags = flags.setFlags as typeof setFlags;
  setFlags({ runs: true, machines: false, pipelines: true });
  (globalThis as unknown as Record<string, unknown>).__agentosLinkHub = {
    presence: () => "offline",
    hasCap: () => null,
    tellAgents: () => {},
    tellUp: () => {},
  };
  pl = await import("../../lib/pipelines/hub");
  cmd = await import("../../lib/commands/hub");
  store = await import("../../lib/pipelines/store");
  R = (await import("../../lib/pipelines/types")).PIPELINE_REFUSALS;
  setCommandsHere = (await import("../../lib/commands/switch")).setCommandsHere;
  setCommandsHere(true);
  db = (await import("../../lib/db")).getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'proj', ?)`
  ).run(work);
  for (const id of ["s1", "s2", "s3"]) {
    db.prepare(
      `INSERT INTO sessions (id, name, project_id, working_directory) VALUES (?, ?, 'p1', ?)`
    ).run(id, `Chat ${id}`, work);
  }
  db.prepare(
    `INSERT INTO sessions (id, name, working_directory) VALUES ('nop', 'No project', ?)`
  ).run(work);
  db.prepare(
    `INSERT INTO sessions (id, name, project_id, working_directory, started_by) VALUES ('sj', 'Job chat', 'p1', ?, ?)`
  ).run(
    work,
    JSON.stringify({
      machineId: "m_00000000000a",
      machine: "Mac",
      depth: 1,
      at: 1,
      job: { id: "job_000000000001", title: "t", chat: null },
    })
  );
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      {
        cwd: work,
      }
    );
  git("init", "-q");
  fs.writeFileSync(path.join(work, "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-qm", "one");
});

after(() => {
  pl.stopTicker();
  const s = (
    globalThis as unknown as Record<string, { timer?: NodeJS.Timeout | null }>
  ).__agentosCommands;
  if (s?.timer) clearInterval(s.timer);
});

async function until<T>(
  read: () => T | Promise<T>,
  ok: (v: T) => boolean,
  ms = 40_000
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`never: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const round = async () => {
  await cmd.tick();
  await pl.tick();
};
const over = (id: string) =>
  until(
    async () => (await round(), store.runRow(id)!),
    (r) => r.state !== "running"
  );
const steps = (id: string) => store.stepRows(id);
const refused =
  (status: number, text?: string | RegExp) =>
  (e: unknown): boolean => {
    const err = e as { status?: number; message?: string };
    assert.equal(err.status, status, err.message);
    if (typeof text === "string") assert.equal(err.message, text);
    else if (text) assert.match(err.message ?? "", text);
    return true;
  };
const idOf = (runId: string) => runId.replace(/^pipeline:/, "");

let n = 0;
function owner(def: Record<string, unknown>) {
  const item = pl.saveOwner("p1", { def: { version: 1, ...def } }, false);
  return item;
}
const name = () => `Check ${n++}`;

test("an owner's run: steps in order, keep going, a reserved step, failed at the first failure", async () => {
  const item = owner({
    name: "Rig check",
    steps: [
      { name: "Build", run: "echo build" },
      { name: "Fails", run: "exit 3", keepGoing: true },
      { name: "Lint", run: "sleep 1; echo lint" },
      { name: "Screenshots", uses: "screenshots" },
    ],
  });
  assert.equal(item.approval, "approved");
  assert.equal(item.file, "rig-check");
  const view = pl.startOwner(
    { project: "p1", file: item.file, hash: item.hash },
    ctx
  );
  assert.equal(view.source, "pipeline");
  assert.equal(view.title, "Rig check #1");
  assert.equal(view.pipeline?.allowedBy, "confirmed");
  const row = await over(idOf(view.id));
  assert.equal(row.state, "failed");
  assert.equal(row.end_reason, "step_failed");
  assert.equal(row.failed_step, 1);
  const s = steps(row.id);
  assert.deepEqual(
    s.map((x) => x.state),
    ["started", "started", "started", "reserved"]
  );
  const runs = s.slice(0, 3).map((x) => cmd.commandView(x.cmd_id!)!);
  assert.deepEqual(
    runs.map((r) => [r.state, r.exitCode, r.via, r.codeFrom?.kind]),
    [
      ["done", 0, "user", "project"],
      ["failed", 3, "user", "project"],
      ["done", 0, "user", "project"],
    ]
  );
  assert.equal(runs[0].title, "Rig check · Build");
  assert.equal(runs[2].command, "sleep 1; echo lint");
  // One after another
  assert.ok(runs[1].createdAt >= (runs[0].endedAt ?? 0));
  assert.ok(runs[2].createdAt >= (runs[1].endedAt ?? 0));
  const v = pl.viewOf(row.id, ctx)!;
  assert.equal(v.where, "Failed at Fails");
  assert.equal(v.state, "failed");
  assert.equal(v.pipeline?.steps[3].state, "skipped");
  assert.equal(
    v.pipeline?.steps[3].line,
    "It names only its kind, so nothing runs for it. Add its fields to run it."
  );
  assert.ok(v.actions.again && !v.actions.cancel);
  // The step commands belong to the pipeline
  assert.ok(!pl.plainCommandIds({ limit: 200 }).includes(s[0].cmd_id!));
  assert.equal(pl.runOfCommand(s[1].cmd_id!)?.idx, 1);
});

test("a failure without keep going stops the rest", async () => {
  const item = owner({
    name: name(),
    steps: [
      { name: "Fails", run: "exit 2" },
      { name: "Never", run: "echo never" },
    ],
  });
  const view = pl.startOwner(
    { project: "p1", file: item.file, hash: item.hash },
    ctx
  );
  const row = await over(idOf(view.id));
  assert.equal(row.state, "failed");
  assert.equal(row.failed_step, 0);
  assert.deepEqual(
    steps(row.id).map((x) => x.state),
    ["started", "not_run"]
  );
  const v = pl.viewOf(row.id, ctx)!;
  assert.equal(v.pipeline?.steps[1].line, "Didn't run because Fails failed.");
});

test("Stop mid-step stops that command and the rest don't run", async () => {
  const item = owner({
    name: name(),
    steps: [
      { name: "Sleep", run: "sleep 30" },
      { name: "After", run: "echo after" },
    ],
  });
  const view = pl.startOwner(
    { project: "p1", file: item.file, hash: item.hash },
    ctx
  );
  const id = idOf(view.id);
  const first = await until(
    async () => (await round(), cmd.commandView(steps(id)[0].cmd_id!)!),
    (r) => r.state === "running"
  );
  const stopped = await pl.stopRun(id, undefined, ctx);
  assert.equal(stopped.state, "cancelled");
  assert.equal(stopped.where, "Cancelled at Sleep");
  const c = await until(
    async () => (await round(), cmd.commandView(first.id)!),
    (r) => r.state === "stopped"
  );
  assert.equal(c.endReason, "cancelled");
  assert.equal(steps(id)[1].state, "not_run");
  assert.equal(
    pl.viewOf(id, ctx)!.pipeline?.steps[1].line,
    "Didn't run because the run was cancelled."
  );
  // Stopping again is harmless
  assert.equal((await pl.stopRun(id, undefined, ctx)).state, "cancelled");
  await assert.rejects(
    pl.stopRun("pl_000000000000", undefined, ctx),
    refused(404)
  );
});

test("the switch going off mid-run cancels it with that reason", async () => {
  const item = owner({
    name: name(),
    steps: [
      { name: "Sleep", run: "sleep 30" },
      { name: "After", run: "echo after" },
    ],
  });
  const view = pl.startOwner(
    { project: "p1", file: item.file, hash: item.hash },
    ctx
  );
  const id = idOf(view.id);
  await until(
    async () => (await round(), cmd.commandView(steps(id)[0].cmd_id!)!.state),
    (s) => s === "running"
  );
  setCommandsHere(false);
  await cmd.cancelCommandsOn("hub", "switch_off");
  const row = await over(id);
  setCommandsHere(true);
  assert.equal(row.state, "cancelled");
  assert.equal(row.end_reason, "switch_off");
  assert.equal(
    pl.viewOf(id, ctx)!.where,
    `Cancelled: commands were turned off for ${pl.viewOf(id, ctx)!.pipeline ? cmd.commandView(steps(id)[0].cmd_id!)!.machineName : ""}`
  );
});

test("a step whose command run is refused fails the run at that step", async () => {
  const item = owner({
    name: name(),
    steps: [
      { name: "First", run: "sleep 2" },
      { name: "Second", run: "echo two" },
    ],
  });
  const view = pl.startOwner(
    { project: "p1", file: item.file, hash: item.hash },
    ctx
  );
  const id = idOf(view.id);
  // The switch goes off while step 1 runs (without a cancel): step 2 is refused
  await until(
    async () => (await round(), cmd.commandView(steps(id)[0].cmd_id!)!.state),
    (st) => st === "running"
  );
  setCommandsHere(false);
  const row = await over(id);
  setCommandsHere(true);
  assert.equal(row.state, "failed");
  assert.equal(row.failed_step, 1);
  const s = steps(id)[1];
  assert.equal(s.state, "refused");
  assert.match(s.error ?? "", /Commands are off for/);
  assert.equal(pl.viewOf(id, ctx)!.pipeline?.steps[1].state, "failed");
});

test("Run again runs the stored version, even after the file changed", async () => {
  const item = owner({
    name: "Again check",
    steps: [{ name: "Say", run: "echo first" }],
  });
  const view = pl.startOwner(
    { project: "p1", file: item.file, hash: item.hash },
    ctx
  );
  const first = await over(idOf(view.id));
  // Edited by hand: a new version the owner hasn't seen
  const file = path.join(work, ".agent-os", "pipelines", `${item.file}.json`);
  fs.writeFileSync(
    file,
    fs.readFileSync(file, "utf8").replace("echo first", "echo second")
  );
  assert.throws(
    () => pl.startAgain({ again: first.id, hash: "0".repeat(64) }, ctx),
    refused(409)
  );
  assert.throws(
    () => pl.startAgain({ again: "pl_zz", hash: first.hash }, ctx),
    refused(404)
  );
  const again = pl.startAgain({ again: first.id, hash: first.hash }, ctx);
  const row = await over(idOf(again.id));
  assert.equal(row.text, first.text);
  assert.equal(row.via, "again");
  assert.equal(row.again_of, first.id);
  assert.equal(row.number, 2);
  assert.equal(
    cmd.commandView(steps(row.id)[0].cmd_id!)!.command,
    "echo first"
  );
  assert.ok(store.isApproved("p1", item.file, first.hash));
  // The file as it is now: changed since approved, with the difference
  const full = pl.fullFor("p1", item.file);
  assert.equal(full.item.approval, "changed");
  assert.deepEqual(
    full.diff
      ?.filter((l) => l.kind === "+" || l.kind === "-")
      .map((l) => `${l.kind}${l.text.trim()}`),
    ['-"run": "echo first"', '+"run": "echo second"']
  );
  assert.equal(full.earlier.length, 2);
  // The owner's start of the new version needs that version's hash
  assert.throws(
    () =>
      pl.startOwner({ project: "p1", file: item.file, hash: item.hash }, ctx),
    refused(409, R.changed)
  );
});

test("chats: approved, their own, another chat's own, unapproved, and the guards", async () => {
  const approved = owner({
    name: "Chat approved",
    steps: [{ name: "Say", run: "echo hi" }],
  });
  // By name or by file
  const a = pl.startChat("s1", { file: "Chat approved" }, ctx);
  assert.equal(a.pipeline?.allowedBy, "approved");
  assert.equal(a.startedBy?.sessionId, "s1");
  const aRow = await over(idOf(a.id));
  const aCmd = cmd.commandView(steps(aRow.id)[0].cmd_id!)!;
  assert.equal(aCmd.via, "chat");
  assert.equal(aCmd.sessionId, "s1");
  assert.equal(aCmd.codeFrom?.kind, "session");
  assert.equal(
    pl.startChat("s1", { file: approved.file }, ctx).source,
    "pipeline"
  );

  // Its own save
  const own = pl.saveChat(
    "s2",
    {
      def: {
        version: 1,
        name: "Chat own",
        steps: [{ name: "Say", run: "echo own" }],
      },
    },
    false
  );
  assert.equal(own.approval, "chat");
  assert.equal(own.mayStart, "own");
  assert.equal(own.savedBy?.sessionId, "s2");
  const o = pl.startChat("s2", { file: own.file }, ctx);
  assert.equal(o.pipeline?.allowedBy, "own");
  // Another chat's own save: refused
  assert.throws(
    () => pl.startChat("s1", { file: own.file }, ctx),
    refused(403, R.not_approved("Chat own"))
  );
  const s1List = pl.listFor({ session: "s1" });
  const seen = s1List.pipelines.find((p) => p.file === own.file)!;
  assert.equal(seen.mayStart, null);
  assert.equal(seen.why, R.not_approved("Chat own"));

  // Written by hand: nobody's, refused
  fs.writeFileSync(
    path.join(work, ".agent-os", "pipelines", "by-hand.json"),
    JSON.stringify({
      version: 1,
      name: "By hand",
      steps: [{ name: "X", run: "echo x" }],
    })
  );
  assert.throws(
    () => pl.startChat("s1", { file: "by-hand" }, ctx),
    refused(403, R.not_approved("By hand"))
  );
  // An approved file edited by a chat (not through AgentOS) loses its approval
  const ap = path.join(work, ".agent-os", "pipelines", `${approved.file}.json`);
  const before = fs.readFileSync(ap, "utf8");
  fs.writeFileSync(ap, before.replace("echo hi", "echo changed"));
  assert.throws(
    () => pl.startChat("s1", { file: approved.file }, ctx),
    refused(403)
  );
  // The chat's own save of the edit: its own again
  const edited = pl.saveChat(
    "s1",
    {
      file: approved.file,
      baseHash: pl
        .listFor({ session: "s1" })
        .pipelines.find((p) => p.file === approved.file)!.hash,
      def: {
        version: 1,
        name: "Chat approved",
        steps: [{ name: "Say", run: "echo edited" }],
      },
    },
    true
  );
  assert.equal(edited.mayStart, "own");
  assert.equal(edited.approval, "changed");
  // A stale base: refused as changed
  assert.throws(
    () =>
      pl.saveChat(
        "s1",
        {
          file: approved.file,
          baseHash: "0".repeat(64),
          def: { version: 1, name: "Z", steps: [{ name: "a", run: "b" }] },
        },
        true
      ),
    refused(409, R.changed)
  );

  // The switch off: refused in the chat's words
  setCommandsHere(false);
  assert.throws(
    () => pl.startChat("s2", { file: own.file }, ctx),
    refused(409, /Chats can't run commands/)
  );
  setCommandsHere(true);
  // A session another machine's session started; one with no project; no such pipeline
  assert.throws(
    () => pl.startChat("sj", { file: own.file }, ctx),
    refused(403)
  );
  assert.throws(
    () =>
      pl.saveChat(
        "sj",
        { def: { version: 1, name: "J", steps: [{ name: "a", run: "b" }] } },
        false
      ),
    refused(403)
  );
  assert.throws(
    () => pl.startChat("nop", { file: own.file }, ctx),
    refused(409, R.not_in_project)
  );
  assert.throws(
    () => pl.startChat("s2", { file: "nothing-here" }, ctx),
    refused(404)
  );
  assert.throws(() => pl.startChat("s2", { file: "" }, ctx), refused(400));
  for (const id of [idOf(o.id)]) await over(id);
});

test("a chat has at most three live pipeline runs", async () => {
  const item = pl.saveChat(
    "s3",
    {
      def: {
        version: 1,
        name: "Long",
        steps: [{ name: "Wait", run: "sleep 30" }],
      },
    },
    false
  );
  const ids = [0, 1, 2].map((i) => {
    const v = pl.startChat("s3", { file: item.file }, ctx);
    assert.ok(v, String(i));
    return idOf(v.id);
  });
  assert.throws(
    () => pl.startChat("s3", { file: item.file }, ctx),
    refused(429, R.chat_live)
  );
  // A chat stops only its own
  await assert.rejects(
    pl.stopRun(ids[0], "s1", ctx),
    refused(403, R.other_chat)
  );
  for (const id of ids) await pl.stopRun(id, "s3", ctx);
  for (const id of ids) assert.equal(store.runRow(id)!.state, "cancelled");
  await until(
    async () => (
      await round(),
      cmd
        .listCommands({})
        .filter((c) => !["done", "failed", "stopped"].includes(c.state)).length
    ),
    (left) => left === 0
  );
});

test("a step starts only within ten minutes of the last end; else the run is lost", async () => {
  const text = JSON.stringify({
    version: 1,
    name: "Old",
    steps: [{ name: "A", run: "echo a" }],
  });
  const row = store.insertRun(
    {
      id: store.newRunId(),
      project_id: "p1",
      file: "old",
      name: "Old",
      hash: "f".repeat(64),
      text,
      machine_id: "hub",
      code_from: JSON.stringify({ kind: "project", id: "p1", name: "proj" }),
      via: "user",
      origin_session: null,
      origin_name: null,
      allowed_by: "confirmed",
      created_at: Date.now() - 600_001 - 1000,
      again_of: null,
    },
    [{ reserved: false }]
  );
  await pl.tick();
  const after = store.runRow(row.id)!;
  assert.equal(after.state, "cancelled");
  assert.equal(after.end_reason, "lost");
  assert.equal(steps(row.id)[0].state, "not_run");
  assert.equal(pl.viewOf(row.id, ctx)!.where, "AgentOS stopped following it");
});

test("Pipelines turned off mid-run: the step stops, the run ends, the ticker stops", async () => {
  const item = owner({
    name: name(),
    steps: [
      { name: "Sleep", run: "sleep 30" },
      { name: "After", run: "echo after" },
    ],
  });
  const view = pl.startOwner(
    { project: "p1", file: item.file, hash: item.hash },
    ctx
  );
  const id = idOf(view.id);
  await until(
    async () => (await round(), cmd.commandView(steps(id)[0].cmd_id!)!.state),
    (s) => s === "running"
  );
  assert.equal(pl.tickerRunning(), true);
  setFlags({ pipelines: false });
  await pl.tick();
  const row = store.runRow(id)!;
  assert.equal(row.state, "cancelled");
  assert.equal(row.end_reason, "pipelines_off");
  assert.equal(pl.tickerRunning(), false);
  const c = await until(
    async () => (await cmd.tick(), cmd.commandView(steps(id)[0].cmd_id!)!),
    (r) => r.state === "stopped"
  );
  assert.equal(c.endReason, "cancelled");
  // Off: nothing listed, no ticker made, nothing started at boot
  assert.deepEqual(pl.listPipelineRuns(ctx), []);
  pl.ensureTicker();
  assert.equal(pl.tickerRunning(), false);
  await pl.startPipelines();
  assert.equal(pl.tickerRunning(), false);
  setFlags({ pipelines: true });
});

test("the owner's save, approve and list; refusals", () => {
  const item = owner({ name: "Listed", steps: [{ name: "A", run: "echo a" }] });
  const list = pl.listFor({ user: true, project: "p1" });
  assert.equal(list.folder, "ok");
  assert.ok(list.pipelines.some((p) => p.file === item.file));
  const got = list.pipelines.find((p) => p.file === item.file)!;
  assert.equal(got.machine.id, "hub");
  assert.equal(got.machine.why, null);
  assert.equal(got.version, got.hash.slice(0, 8));
  // A second save by the same name gets its own file
  const second = owner({
    name: "Listed",
    steps: [{ name: "A", run: "echo b" }],
  });
  assert.equal(second.file, `${item.file}-2`);
  // A bad definition says which field
  assert.throws(
    () =>
      pl.saveOwner(
        "p1",
        { def: { version: 1, name: "<x>", steps: [] } },
        false
      ),
    (e: unknown) => {
      const err = e as { status: number; extra: { field?: string } };
      assert.equal(err.status, 400);
      assert.equal(err.extra.field, "name");
      return true;
    }
  );
  // Approve: only the version shown
  fs.writeFileSync(
    path.join(work, ".agent-os", "pipelines", "to-approve.json"),
    JSON.stringify({
      version: 1,
      name: "To approve",
      steps: [{ name: "X", run: "echo x" }],
    })
  );
  const fresh = pl
    .listFor({ user: true, project: "p1" })
    .pipelines.find((p) => p.file === "to-approve")!;
  assert.equal(fresh.approval, "new");
  assert.throws(
    () => pl.approve("p1", "to-approve", "0".repeat(64)),
    refused(409)
  );
  assert.equal(pl.approve("p1", "to-approve", fresh.hash).approval, "approved");
  // An unknown machine
  const far = owner({
    name: "Far",
    machine: "Nowhere",
    steps: [{ name: "A", run: "echo a" }],
  });
  assert.equal(far.machine.id, null);
  assert.equal(far.machine.why, R.no_machine("Nowhere"));
  assert.throws(
    () => pl.startOwner({ project: "p1", file: far.file, hash: far.hash }, ctx),
    refused(409, R.no_machine("Nowhere"))
  );
  // Only reserved steps: nothing to run
  const later = owner({
    name: "Later",
    steps: [{ name: "S", uses: "screenshots" }],
  });
  assert.throws(
    () =>
      pl.startOwner({ project: "p1", file: later.file, hash: later.hash }, ctx),
    refused(409, R.no_commands)
  );
  assert.throws(
    () => pl.listFor({ user: true, project: "nope" }),
    refused(404)
  );
  assert.throws(
    () => pl.listFor({ user: true, project: "../x" }),
    refused(404)
  );
  assert.throws(() => pl.fullFor("p1", "../etc"), refused(400));
});
