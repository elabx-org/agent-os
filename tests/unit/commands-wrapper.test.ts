/**
 * The real wrapper (scripts/agentos-command.mjs) run through lib/commands/exec.ts
 * in a temporary AgentOS home, with harmless commands only.
 */

import test, { before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-cmdwrap-"));
process.env.AGENT_OS_HOME = path.join(tmp, "home");
process.env.RIG_SECRET = "planted-secret";
process.env.AGENTOS_SHA = "abc";

let exec: typeof import("../../lib/commands/exec");
let CUT_LINE: RegExp;
before(async () => {
  exec = await import("../../lib/commands/exec");
  ({ CUT_LINE } = await import("../../lib/commands/types"));
});

let n = 0;
const newId = () => `cmd_${(++n).toString(16).padStart(12, "0")}`;
const work = path.join(tmp, "work");
fs.mkdirSync(work, { recursive: true });

async function run(
  command: string,
  extra: Partial<Parameters<typeof exec.startWrapper>[0]> = {}
) {
  const id = newId();
  await exec.startWrapper({
    id,
    command,
    cwd: work,
    cache: path.join(tmp, "cache"),
    limitMs: 60_000,
    ...extra,
  });
  return id;
}

async function final(id: string, ms = 20_000) {
  const until = Date.now() + ms;
  for (;;) {
    const state = exec.readState(id);
    if (state?.final) return state;
    if (Date.now() > until)
      throw new Error(`${id} never ended: ${JSON.stringify(state)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const logOf = (id: string) => fs.readFileSync(exec.runPaths(id).log, "utf8");

test("a command that succeeds", async () => {
  const id = await run("printf 'a\\nb\\n'");
  const state = await final(id);
  assert.equal(state.exitCode, 0);
  assert.equal(state.reason, "exit");
  assert.equal(logOf(id), "a\nb\n");
  assert.equal(state.bytes, 4);
  assert.equal(state.cutAt, null);
  const mode = fs.statSync(exec.runPaths(id).dir).mode & 0o777;
  assert.equal(mode, 0o700);
  assert.equal(fs.statSync(exec.runPaths(id).spec).mode & 0o777, 0o600);
});

test("an exit code, stderr merged, stdin closed", async () => {
  const id = await run(
    `node -e "console.error('to stderr'); process.exit(65)"`
  );
  const state = await final(id);
  assert.equal(state.exitCode, 65);
  assert.equal(state.reason, "exit");
  assert.equal(logOf(id), "to stderr\n");
  const cat = await run("cat; echo after");
  const s2 = await final(cat, 10_000);
  assert.equal(s2.exitCode, 0);
  assert.equal(logOf(cat), "after\n");
});

test("the head and the tail are kept around one cut", async () => {
  process.env.AGENTOS_COMMAND_LOG_MAX = "8192";
  try {
    const id = await run("seq 1 200000");
    const state = await final(id);
    const full = execFileSync("seq", ["1", "200000"], {
      maxBuffer: 16 * 1024 * 1024,
    });
    const log = fs.readFileSync(exec.runPaths(id).log);
    assert.equal(state.cutAt, 4096);
    assert.deepEqual(log.subarray(0, 4096), full.subarray(0, 4096));
    const rest = log.subarray(4096).toString("latin1");
    const m = CUT_LINE.exec(rest);
    assert.ok(m, rest.slice(0, 120));
    assert.equal(Number(m[1]), full.length - 8192);
    assert.equal(state.dropped, full.length - 8192);
    assert.deepEqual(
      log.subarray(4096 + m[0].length),
      full.subarray(full.length - 4096)
    );
    assert.equal(state.bytes, log.length);
  } finally {
    delete process.env.AGENTOS_COMMAND_LOG_MAX;
  }
});

test("output under head + tail is all kept, with no cut", async () => {
  process.env.AGENTOS_COMMAND_LOG_MAX = "8192";
  try {
    const id = await run("seq 1 1500");
    const state = await final(id);
    assert.equal(state.cutAt, null);
    assert.equal(state.dropped, 0);
    assert.equal(logOf(id), execFileSync("seq", ["1", "1500"]).toString());
  } finally {
    delete process.env.AGENTOS_COMMAND_LOG_MAX;
  }
});

test("the time limit stops it", async () => {
  const began = Date.now();
  const id = await run("echo start; sleep 30", { limitMs: 1000 });
  const state = await final(id);
  assert.equal(state.reason, "timeout");
  assert.ok(Date.now() - began < 12_000);
  assert.equal(logOf(id), "start\n");
});

test("cancel stops the whole group, children of children too", async () => {
  const id = await run("sh -c 'sleep 30 & sleep 30 & wait'");
  let state = exec.readState(id);
  for (let i = 0; i < 50 && !state?.pgid; i++) {
    await new Promise((r) => setTimeout(r, 100));
    state = exec.readState(id);
  }
  assert.ok(state?.pgid);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(exec.groupAlive(state!.pgid));
  assert.ok(exec.wrapperAlive(id, state));
  await exec.cancelRun(id, "cancelled");
  const done = await final(id);
  assert.equal(done.reason, "cancelled");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(exec.groupAlive(state!.pgid), false);
  // The switch's reason comes through too
  const id2 = await run("sleep 30");
  await new Promise((r) => setTimeout(r, 500));
  await exec.cancelRun(id2, "switch_off");
  assert.equal((await final(id2)).reason, "switch_off");
});

test("the run outlives the process that started it", async () => {
  const id = newId();
  const code = `
    const m = await import(${JSON.stringify(path.resolve("lib/commands/exec.ts"))});
    await m.startWrapper({ id: ${JSON.stringify(id)}, command: "sleep 1; echo survived", cwd: ${JSON.stringify(work)}, cache: "/tmp", limitMs: 60000 });
    process.exit(0);
  `;
  execFileSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", code],
    {
      env: { ...process.env },
      timeout: 30_000,
    }
  );
  const state = await final(id);
  assert.equal(state.exitCode, 0);
  assert.equal(logOf(id), "survived\n");
});

test("nothing of AgentOS's environment reaches the command", async () => {
  const id = await run("env | sort");
  await final(id);
  const env = logOf(id);
  for (const name of [
    "RIG_SECRET",
    "AGENT_OS_HOME",
    "AGENTOS_SHA",
    "NODE_OPTIONS",
  ]) {
    assert.ok(!new RegExp(`^${name}=`, "m").test(env), name);
  }
  assert.ok(!env.includes("planted-secret"));
  assert.match(env, /^AGENTOS_CACHE=/m);
  assert.match(env, /^CI=1$/m);
  assert.match(env, /^TERM=dumb$/m);
});

test("a wrong shell or folder fails plainly", async () => {
  const id = await run("echo hi", { cwd: path.join(tmp, "missing") });
  const state = await final(id);
  assert.equal(state.reason, "error");
  assert.ok(state.error);
});

test("a pid that is no longer the run's is never signalled", async () => {
  const id = newId();
  const paths = exec.runPaths(id);
  fs.mkdirSync(paths.dir, { recursive: true });
  // This test's own pid with a start time that isn't its own: a reused pid
  fs.writeFileSync(
    paths.state,
    JSON.stringify({
      v: 1,
      wrapperPid: process.pid,
      pid: process.pid,
      pgid: process.pid,
      pidStart: "not-its-start",
      startedAt: Date.now(),
      final: false,
    })
  );
  const state = exec.readState(id);
  assert.equal(exec.wrapperAlive(id, state), false);
  assert.equal(exec.childAlive(state), false);
  assert.equal(exec.killOrphan(state!), false);
  await exec.cancelRun(id, "cancelled");
  // Still here to say so
  assert.ok(true);
});

test("ids are checked before any path is made", () => {
  assert.throws(() => exec.runPaths("../etc"));
  assert.throws(() => exec.runPaths("job_0123456789ab"));
});
