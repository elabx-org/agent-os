/**
 * Command runs on a linked machine (lib/commands/machine.ts), as its hub
 * asks through the inbox: the machine's own guards, the run's life from
 * prepare to the end, cancel, the switch going off, and a restart. Harmless
 * commands only, in a temporary home.
 */

import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-cmdmachine-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

type M = typeof import("../../lib/commands/machine");
let m: M;
let store: typeof import("../../lib/jobs/store");
let runner: typeof import("../../lib/commands/runner");
let exec: typeof import("../../lib/commands/exec");

const link = globalThis as unknown as {
  __agentosLinkClient?: { agents: boolean | null; commands: boolean } | null;
};
const allow = (agents: boolean | null, commands: boolean) => {
  link.__agentosLinkClient = { agents, commands };
};

before(async () => {
  m = await import("../../lib/commands/machine");
  store = await import("../../lib/jobs/store");
  runner = await import("../../lib/commands/runner");
  exec = await import("../../lib/commands/exec");
});

let n = 0;
const newId = () => `cmd_${(++n).toString(16).padStart(12, "a")}`;

const body = (command: string, extra: Record<string, unknown> = {}) => ({
  kind: "command",
  title: "A test",
  origin: { session: "s1", name: "Chat", from: "Unraid" },
  repo: null,
  head: null,
  snapshot: null,
  run: { command, limitMs: 60_000 },
  ...extra,
});

async function prepared(command: string, extra = {}) {
  const id = newId();
  const clean = m.cleanCommandPrepare(body(command, extra));
  assert.ok(clean);
  await m.prepareCommand(id, clean);
  return id;
}

async function until<T>(
  read: () => T | Promise<T>,
  ok: (v: T) => boolean,
  ms = 20_000
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`never: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const reportOf = (id: string) => m.commandReport(id);

test("the prepare body is checked, and an older machine refuses it", async () => {
  const { cleanPrepare } = await import("../../lib/jobs/runner");
  const { JOB_ID } = await import("../../lib/jobs/types");
  // An older machine reads it as a job: no task, so not that
  assert.equal(cleanPrepare(body("echo hi")), null);
  assert.ok(!JOB_ID.test("cmd_0123456789ab"));
  assert.equal(
    m.cleanCommandPrepare({ ...body("echo hi"), kind: "agent" }),
    null
  );
  assert.equal(m.cleanCommandPrepare(body("")), null);
  assert.equal(m.cleanCommandPrepare(body("echo \u0000")), null);
  assert.equal(m.cleanCommandPrepare(body("x".repeat(8001))), null);
  assert.equal(
    m.cleanCommandPrepare(
      body("echo", {
        repo: { name: "x", subdir: "../up" },
        head: "a".repeat(40),
      })
    ),
    null
  );
  const clamped = m.cleanCommandPrepare(
    body("echo", { run: { command: "echo", limitMs: 1e12 } })
  );
  assert.equal(clamped?.run.limitMs, 180 * 60_000);
  const titled = m.cleanCommandPrepare(body("npm test\nmore", { title: "" }));
  assert.equal(titled?.title, "npm test");
  // Only these fields come through: nothing else from the hub's body
  const extra = m.cleanCommandPrepare(
    body("echo", { env: { X: "1" }, shell: "/bin/evil", cwd: "/" })
  ) as unknown as Record<string, unknown>;
  assert.equal(extra.env, undefined);
  assert.equal(extra.shell, undefined);
  assert.equal(extra.cwd, undefined);
});

test("the machine refuses unless its hub said commands are allowed", async () => {
  const clean = m.cleanCommandPrepare(body("echo hi"))!;
  for (const [agents, commands] of [
    [null, false],
    [true, false],
    [false, true],
    [null, true],
  ] as const) {
    allow(agents, commands);
    await assert.rejects(
      m.prepareCommand(newId(), clean),
      (e: { status?: number }) => e.status === 403
    );
  }
  link.__agentosLinkClient = null;
  await assert.rejects(
    m.prepareCommand(newId(), clean),
    (e: { status?: number }) => e.status === 403
  );
  await assert.rejects(m.prepareCommand("job_0123456789ab", clean));
});

test("a run from prepare to its end, with its log by offset", async () => {
  allow(true, true);
  const id = await prepared("printf 'one\\ntwo\\n'; echo done");
  await assert.rejects(
    m.prepareCommand(id, m.cleanCommandPrepare(body("echo"))!),
    (e: { status?: number }) => e.status === 409
  );
  const row = store.jobRow(id, "run")!;
  assert.equal(row.kind, "command");
  assert.equal(row.task, "");
  assert.equal(row.state, "sending");
  m.startCommand(id);
  const report = await until(
    () => reportOf(id),
    (r) => !!r?.log.final
  );
  assert.equal(report!.state, "done");
  assert.equal(report!.exitCode, 0);
  assert.equal(report!.endReason, "exit");
  assert.equal(report!.log.size, "one\ntwo\ndone\n".length);
  assert.equal(report!.tail, null);
  const all = await m.readCommandLog(id, 0, 1000);
  assert.ok(all.ok && all.bytes.toString() === "one\ntwo\ndone\n");
  const part = await m.readCommandLog(id, 4, 3);
  assert.ok(part.ok && part.bytes.toString() === "two");
  const end = await m.readCommandLog(id, report!.log.size, 10);
  assert.ok(end.ok && end.bytes.length === 0);
  assert.deepEqual(await m.readCommandLog(id, report!.log.size + 1, 10), {
    ok: false,
    status: 416,
  });
  assert.deepEqual(await m.readCommandLog("cmd_ffffffffffff", 0, 10), {
    ok: false,
    status: 404,
  });
  // Its folder goes by the usual rules
  const done = store.jobRow(id, "run")!;
  assert.ok(done.folder && fs.existsSync(done.folder));
  await runner.sweepRuns(Date.now() + 2 * 60 * 60 * 1000);
  assert.equal(store.jobRow(id, "run")!.folder, null);
  assert.equal(fs.existsSync(done.folder!), false);
});

test("a non-zero exit fails with its code", async () => {
  allow(true, true);
  const id = await prepared(`node -e "process.exit(65)"`);
  m.startCommand(id);
  const report = await until(
    () => reportOf(id),
    (r) => !!r?.log.final
  );
  assert.equal(report!.state, "failed");
  assert.equal(report!.exitCode, 65);
  assert.match(report!.result ?? "", /Exited with code 65/);
});

test("two at once; a third is refused", async () => {
  allow(true, true);
  const a = await prepared("sleep 30");
  const b = await prepared("sleep 30");
  await assert.rejects(
    m.prepareCommand(newId(), m.cleanCommandPrepare(body("echo"))!),
    (e: { status?: number }) => e.status === 429
  );
  m.startCommand(a);
  m.startCommand(b);
  await until(
    () => store.jobRow(b, "run")!.state,
    (s) => s === "running"
  );
  await until(
    () => exec.readState(b),
    (s) => !!s?.pgid
  );
  // The hub turns commands off: both stop, at once
  const stopped = await m.cancelAllCommands("switch_off");
  assert.equal(stopped, 2);
  for (const id of [a, b]) {
    const r = await until(
      () => reportOf(id),
      (x) => !!x?.log.final
    );
    assert.equal(r!.state, "stopped");
    assert.equal(r!.endReason, "switch_off");
    const st = exec.readState(id)!;
    assert.equal(exec.groupAlive(st.pgid), false);
  }
});

test("start is refused when the switch went off after prepare", async () => {
  allow(true, true);
  const id = await prepared("echo never");
  allow(true, false);
  assert.throws(
    () => m.startCommand(id),
    (e: { status?: number }) => e.status === 403
  );
  await until(
    () => store.jobRow(id, "run")!.state,
    (s) => s === "stopped"
  );
  assert.equal(store.jobRow(id, "run")!.end_reason, "switch_off");
  assert.equal(exec.readState(id), null);
});

test("cancel from the hub stops the group", async () => {
  allow(true, true);
  const id = await prepared("sh -c 'sleep 30 & wait'");
  m.startCommand(id);
  const st = await until(
    () => exec.readState(id),
    (s) => !!s?.pgid
  );
  assert.equal(await m.stopCommand(id, "cancelled"), true);
  const r = await until(
    () => reportOf(id),
    (x) => !!x?.log.final
  );
  assert.equal(r!.state, "stopped");
  assert.equal(r!.endReason, "cancelled");
  assert.equal(exec.groupAlive(st!.pgid), false);
  assert.equal(await m.stopCommand("cmd_ffffffffffff", "cancelled"), false);
});

test("after a restart: finished, still running, lost, and cut off in set-up", async () => {
  allow(true, true);
  // Still running: its wrapper outlives the restart
  const running = await prepared("sleep 3; echo late");
  m.startCommand(running);
  await until(
    () => store.jobRow(running, "run")!.state,
    (s) => s === "running"
  );
  // Lost: a row that says running, with nothing behind it
  const lost = newId();
  store.insertJob({
    id: lost,
    role: "run",
    kind: "command",
    machine_id: "hub",
    title: "lost",
    task: "",
    command: "echo",
    state: "running",
    limit_ms: 60_000,
  });
  store.updateJob(lost, "run", { started_at: Date.now() - 120_000 });
  // Cut off while its folder was being made
  const cut = newId();
  store.insertJob({
    id: cut,
    role: "run",
    kind: "command",
    machine_id: "hub",
    title: "cut",
    task: "",
    command: "echo",
    state: "sending",
    folder: path.join(tmp, "nowhere"),
  });
  // A restart: the supervisor's own state is gone
  delete (globalThis as Record<string, unknown>).__agentosCommandRunner;
  await m.resumeCommands();
  assert.equal(store.jobRow(cut, "run")!.state, "failed");
  assert.match(
    store.jobRow(cut, "run")!.error ?? "",
    /restarted while it was being set up/
  );
  // Not at first sight: its end may be being written just then
  await runner.superviseAll();
  assert.equal(store.jobRow(lost, "run")!.state, "running");
  await runner.superviseAll(Date.now() + runner.LOST_AFTER_MS + 1);
  assert.equal(store.jobRow(lost, "run")!.state, "failed");
  assert.equal(store.jobRow(lost, "run")!.end_reason, "lost");
  assert.equal(store.jobRow(running, "run")!.state, "running");
  const r = await until(
    () => reportOf(running),
    (x) => !!x?.log.final
  );
  assert.equal(r!.state, "done");
  assert.equal(
    (
      (await m.readCommandLog(running, 0, 100)) as { bytes: Buffer }
    ).bytes.toString(),
    "late\n"
  );
});

test("on macOS: a wrapper read with a cut command line is still alive, and a run that ended while its group drained is done", async () => {
  allow(true, true);
  // macOS ps with no terminal (launchd) cuts its lines at 80 columns unless
  // asked not to with -ww; a stand-in that does just that
  const bin = path.join(tmp, "macps");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, "ps"),
    `#!/bin/bash
wide=0; pid=""; fmt=""
while [ $# -gt 0 ]; do case "$1" in -ww) wide=1; shift;; -p) pid=$2; shift 2;; -o) fmt=$2; shift 2;; *) shift;; esac; done
[ -d /proc/$pid ] || exit 1
case "$fmt" in
  args=) line=$(tr '\\0' ' ' < /proc/$pid/cmdline); [ $wide = 1 ] && echo "$line" || echo "\${line:0:79}" ;;
  lstart=) awk '{print $22}' /proc/$pid/stat ;;
esac
`,
    { mode: 0o755 }
  );
  const id = await prepared("(sleep 3) & echo built");
  m.startCommand(id);
  await until(
    () => store.jobRow(id, "run")!.state,
    (s) => s === "running"
  );
  // The shell has ended; what it left holds the output a little longer
  await new Promise((r) => setTimeout(r, 800));
  const st = exec.readState(id)!;
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const PATH = process.env.PATH;
  Object.defineProperty(process, "platform", { value: "darwin" });
  process.env.PATH = `${bin}:${PATH}`;
  try {
    assert.ok(fs.readFileSync(`/proc/${st.wrapperPid}/cmdline`).length > 80);
    assert.equal(exec.wrapperAlive(id, st), true);
    const r = await m.commandReport(id);
    assert.equal(r?.state, "running");
  } finally {
    Object.defineProperty(process, "platform", platform);
    process.env.PATH = PATH;
  }
  const done = await until(
    () => reportOf(id),
    (x) => !!x?.log.final
  );
  assert.equal(done!.state, "done");
  assert.equal(done!.exitCode, 0);
});

test("a run an older build ended while its wrapper ran: the wrapper's end wins, and a cancel still stops it", async () => {
  allow(true, true);
  // An older build's sweep took the row for a job and failed it
  const ended = await prepared("sleep 1; echo fine");
  m.startCommand(ended);
  await until(
    () => store.jobRow(ended, "run")!.state,
    (s) => s === "running"
  );
  store.updateJob(ended, "run", {
    state: "failed",
    error: "Its session on this machine was removed.",
    ended_at: Date.now(),
    log_meta: null,
  });
  const r = await until(
    () => reportOf(ended),
    (x) => !!x?.log.final
  );
  assert.equal(r!.state, "done");
  assert.equal(r!.exitCode, 0);
  assert.equal(r!.error, null);
  // The same, still running: a cancel reaches it all the same
  const going = await prepared("sleep 30");
  m.startCommand(going);
  const st = await until(
    () => exec.readState(going),
    (s) => !!s?.pgid
  );
  store.updateJob(going, "run", {
    state: "failed",
    ended_at: Date.now(),
    log_meta: null,
  });
  assert.equal(await m.stopCommand(going, "cancelled"), true);
  await until(
    () => exec.readState(going),
    (s) => !!s?.final
  );
  assert.equal(exec.groupAlive(st!.pgid), false);
});

test("a cancel that comes just after it ended records how it ended", async () => {
  allow(true, true);
  const id = await prepared("echo quick");
  m.startCommand(id);
  await until(
    () => exec.readState(id),
    (s) => !!s?.final
  );
  // Its row still says running: the supervisor hasn't looked yet
  assert.equal(store.jobRow(id, "run")!.state, "running");
  await m.stopCommand(id, "cancelled");
  const row = store.jobRow(id, "run")!;
  assert.equal(row.state, "done");
  assert.equal(row.end_reason, "exit");
});

test("commands never count as jobs", async () => {
  const runs = store.jobsIn("run", [
    "sending",
    "running",
    "waiting",
    "done",
    "failed",
    "stopped",
  ]);
  assert.ok(runs.every((r) => r.kind === "agent"));
  const recent = store.recentJobs("run", { limit: 200 });
  assert.ok(recent.every((r) => r.kind === "agent"));
  assert.ok(
    store.recentJobs("run", { limit: 200, kind: "command" }).length > 0
  );
});

test("a run with files to keep: set aside after it ends, said in its report, removed by the hub", async () => {
  allow(true, true);
  assert.equal(
    m.cleanCommandPrepare(
      body("true", {
        run: { command: "true", limitMs: 60_000, keep: ["../x"] },
      })
    ),
    null
  );
  const id = await prepared("mkdir -p out && printf hi > out/a.txt", {
    run: {
      command: "mkdir -p out && printf hi > out/a.txt",
      limitMs: 60_000,
      keep: ["out/a.txt", "out/none.txt"],
    },
  });
  // Before it runs: nothing said yet
  assert.equal(
    ((await reportOf(id)) as { kept?: { state: string } }).kept?.state,
    "pending"
  );
  m.startCommand(id);
  const report = (await until(
    () => reportOf(id),
    (r) => (r as { kept?: { state: string } } | null)?.kept?.state === "done"
  )) as unknown as {
    kept: { items: { path: string; size?: number; why?: string }[] };
  };
  assert.equal(report.kept.items[0].size, 2);
  assert.equal(report.kept.items[1].why, "missing");
  // Its run folder isn't swept while its files are being kept, and is after
  const { keptDir } = await import("../../lib/commands/kept-store");
  assert.ok(fs.existsSync(keptDir(id)));
  assert.equal(await m.removeKeptHere(id), true);
  assert.ok(!fs.existsSync(keptDir(id)));
  assert.equal(
    ((await reportOf(id)) as { kept?: { state: string } }).kept?.state,
    "removed"
  );
  // A run with nothing to keep says none
  const plain = await prepared("true");
  assert.equal(
    ((await reportOf(plain)) as { kept?: { state: string } }).kept?.state,
    "none"
  );
});
