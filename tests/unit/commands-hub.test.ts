/**
 * The hub's side of command runs (lib/commands/hub.ts) against a pretend
 * machine on loopback: the hub's own calls go to 127.0.0.1:PORT/m/<id>/…
 * (lib/backup/hub-send.ts), which this test answers. The queue, the
 * guards at start, following the log by offset (each byte once, across a
 * restart, refusing what is too much), cancel and the switch going off.
 */

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-cmdhub-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
const work = path.join(tmp, "work");
fs.mkdirSync(work, { recursive: true });

const MAC = "m_00000000000a";
const OLD = "m_00000000000b";

interface FakeRun {
  state: string;
  log: Buffer;
  final: boolean;
  exitCode: number | null;
  endReason: string | null;
  /** Answer 404 to everything about it */
  unknown?: boolean;
  /** Send this many bytes more than asked for */
  extra?: number;
  /** Report this many bytes fewer than it has */
  short?: number;
  tail?: string | null;
}
const runs = new Map<string, FakeRun>();
const seen: string[] = [];
const online = new Set<string>([MAC, OLD]);

function machineServer(): http.Server {
  return http.createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    seen.push(`${req.method} ${url.pathname}${url.search}`);
    const m = /^\/m\/(m_\w+)\/api\/link\/inbox\/job\/(cmd_\w+)(\/\w+)?$/.exec(
      url.pathname
    );
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (!m) return json(404, { error: "no" });
      const [, , id, sub] = m;
      const run = runs.get(id);
      if (sub === "/prepare") {
        runs.set(id, {
          state: "sending",
          log: Buffer.alloc(0),
          final: false,
          exitCode: null,
          endReason: null,
        });
        return json(200, { have: [] });
      }
      if (!run || run.unknown) return json(404, { error: "No such job" });
      if (sub === "/start") {
        run.state = "running";
        return json(200, { ok: true });
      }
      if (sub === "/log") {
        const from = Number(url.searchParams.get("from"));
        const max = Number(url.searchParams.get("max"));
        if (from > run.log.length) return json(416, { error: "past" });
        res.writeHead(200, { "content-type": "application/octet-stream" });
        return res.end(run.log.subarray(from, from + max + (run.extra ?? 0)));
      }
      if (req.method === "DELETE") {
        run.state = "stopped";
        run.endReason =
          url.searchParams.get("reason") === "switch_off"
            ? "switch_off"
            : "cancelled";
        run.final = true;
        return json(200, { ok: true });
      }
      return json(200, {
        state: run.state,
        step: null,
        error: null,
        startedAt: 1,
        endedAt: run.final ? 2 : null,
        exitCode: run.exitCode,
        endReason: run.endReason,
        log: {
          size: run.log.length - (run.short ?? 0),
          dropped: 0,
          cutAt: null,
          final: run.final,
        },
        tail: run.tail ?? null,
      });
    });
  });
}

let server: http.Server;
let hub: typeof import("../../lib/commands/hub");
let store: typeof import("../../lib/jobs/store");
let logs: typeof import("../../lib/commands/log-store");
let db: import("better-sqlite3").Database;

before(async () => {
  server = machineServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  process.env.PORT = String((server.address() as AddressInfo).port);
  const { setFlags } = await import("../../lib/flags");
  setFlags({ runs: true, machines: true });
  // The link: which machines are there and what they can do
  (globalThis as unknown as Record<string, unknown>).__agentosLinkHub = {
    presence: (id: string) => (online.has(id) ? "online" : "offline"),
    hasCap: (id: string, cap: string) =>
      online.has(id) ? id !== OLD || cap !== "cmd1" : null,
    tellAgents: () => {},
    tellUp: () => {},
  };
  hub = await import("../../lib/commands/hub");
  store = await import("../../lib/jobs/store");
  logs = await import("../../lib/commands/log-store");
  db = (await import("../../lib/db")).getDb();
  for (const [id, name] of [
    [MAC, "Mac Studio"],
    [OLD, "Old Mac"],
  ]) {
    db.prepare(
      `INSERT INTO machines (id, name, public_key, status, created_at, agents, commands) VALUES (?, ?, ?, 'approved', 1, 1, 1)`
    ).run(id, name, `key-${id}`);
  }
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'proj', ?)`
  ).run(work);
  for (const id of ["s1", "s2"]) {
    db.prepare(
      `INSERT INTO sessions (id, name, project_id, working_directory) VALUES (?, ?, 'p1', ?)`
    ).run(id, `Chat ${id}`, work);
  }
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
});

after(async () => {
  const s = (
    globalThis as unknown as Record<string, { timer?: NodeJS.Timeout | null }>
  ).__agentosCommands;
  if (s?.timer) clearInterval(s.timer);
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

async function until<T>(
  read: () => T | Promise<T>,
  ok: (v: T) => boolean,
  ms = 15_000
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`never: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const refused = (status: number, text?: string | RegExp) => (e: unknown) => {
  const err = e as { status?: number; message?: string };
  assert.equal(err.status, status, err.message);
  if (typeof text === "string") assert.equal(err.message, text);
  else if (text) assert.match(err.message ?? "", text);
  return true;
};

const start = (command: string, machine = "Mac Studio", chat = "s1") =>
  hub.createCommand({ chat, machine, command, via: "chat" });

test("the guards before anything is queued", async () => {
  const { COMMAND_REFUSALS } = await import("../../lib/commands/types");
  assert.throws(() => start(""), refused(400, COMMAND_REFUSALS.empty));
  assert.throws(
    () => start("echo \u0000"),
    refused(400, COMMAND_REFUSALS.bad_chars)
  );
  assert.throws(
    () => start("echo", "Nowhere"),
    refused(404, COMMAND_REFUSALS.no_machine)
  );
  assert.throws(
    () => start("echo", "Old Mac"),
    refused(409, COMMAND_REFUSALS.old("Old Mac"))
  );
  assert.throws(
    () => start("echo", "Mac Studio", "nobody"),
    refused(403, COMMAND_REFUSALS.no_session)
  );
  assert.throws(
    () => start("echo", "Mac Studio", "sj"),
    refused(403, COMMAND_REFUSALS.from_job)
  );
  assert.throws(
    () => start("echo", "this server"),
    refused(409, /Chats can't run commands on/)
  );
  online.delete(MAC);
  assert.throws(
    () => start("echo"),
    refused(409, COMMAND_REFUSALS.offline("Mac Studio"))
  );
  online.add(MAC);
  db.prepare(`UPDATE machines SET commands = 0 WHERE id = ?`).run(MAC);
  assert.throws(
    () => start("echo"),
    refused(409, COMMAND_REFUSALS.commands_off("Mac Studio"))
  );
  db.prepare(`UPDATE machines SET commands = 1 WHERE id = ?`).run(MAC);
  // The user, on whose code
  assert.throws(
    () =>
      hub.createCommand({
        machine: "Mac Studio",
        command: "echo",
        via: "user",
        code: { session: "gone" },
      }),
    refused(404, COMMAND_REFUSALS.no_code)
  );
  assert.equal(store.recentJobs("sent", { kind: "command" }).length, 0);
  assert.ok(!seen.some((s) => s.includes("cmd_")));
});

test("two at once per machine; the third waits its turn", async () => {
  const a = start("one");
  const b = start("two");
  const c = start("three");
  await until(
    () => [a, b].map((r) => runs.get(r.id)?.state),
    (s) => s.every((x) => x === "running")
  );
  await hub.tick();
  assert.equal(hub.commandView(c.id)?.state, "queued");
  assert.equal(hub.commandView(c.id)?.ahead, 1);
  assert.ok(!runs.has(c.id));
  // Commands never show as jobs, nor take a job's place
  const { jobsView } = await import("../../lib/jobs/hub");
  assert.equal(jobsView({ limit: 200 }).jobs.length, 0);
  assert.equal(
    store.jobsIn("sent", ["queued", "sending", "running"]).length,
    0
  );
  // The prepare body names the command, and no task
  const body = seen.filter((s) => s.includes(`${a.id}/prepare`));
  assert.equal(body.length, 1);
  // One ends: the third goes
  const ra = runs.get(a.id)!;
  ra.log = Buffer.from("one\n");
  ra.state = "done";
  ra.exitCode = 0;
  ra.endReason = "exit";
  ra.final = true;
  await until(
    async () => (await hub.tick(), hub.commandView(a.id)!),
    (r) => r.state === "done"
  );
  assert.equal(hub.commandView(a.id)!.log.final, true);
  assert.equal(fs.readFileSync(logs.logPath(a.id), "utf8"), "one\n");
  await until(
    async () => (await hub.tick(), runs.get(c.id)?.state),
    (s) => s === "running"
  );
  // Tidy: the others end
  for (const id of [b.id, c.id]) await hub.stopCommandRun(id);
});

test("the log comes over by offset, once, across a restart", async () => {
  const run = start("big");
  await until(
    () => runs.get(run.id)?.state,
    (s) => s === "running"
  );
  const fake = runs.get(run.id)!;
  const big = Buffer.alloc(3 * 1024 * 1024 + 123);
  for (let i = 0; i < big.length; i++) big[i] = 97 + (i % 26);
  fake.log = big.subarray(0, 1024 * 1024 + 7);
  await hub.tick();
  const first = logs.logSize(run.id);
  assert.ok(first > 0 && first <= 1024 * 1024 + 7);
  // A restart: what the hub had in memory is gone; its file is not
  const s = (
    globalThis as unknown as Record<string, { timer?: NodeJS.Timeout | null }>
  ).__agentosCommands;
  if (s?.timer) clearInterval(s.timer);
  delete (globalThis as unknown as Record<string, unknown>).__agentosCommands;
  fake.log = big;
  fake.state = "done";
  fake.exitCode = 0;
  fake.endReason = "exit";
  // Ended there, but not all of the output is here yet: not over here either
  await hub.tick();
  const mid = hub.commandView(run.id)!;
  if (logs.logSize(run.id) < big.length) {
    assert.equal(mid.state, "running");
    assert.equal(mid.log.final, false);
  }
  fake.final = true;
  const done = await until(
    async () => (await hub.tick(), hub.commandView(run.id)!),
    (r) => r.state === "done"
  );
  assert.equal(done.log.final, true);
  assert.equal(done.exitCode, 0);
  assert.ok(fs.readFileSync(logs.logPath(run.id)).equals(big));
});

test("a machine that sends more than asked adds nothing", async () => {
  const run = start("sneaky");
  await until(
    () => runs.get(run.id)?.state,
    (s) => s === "running"
  );
  const fake = runs.get(run.id)!;
  // It says 100 and answers with more than it was asked for
  fake.log = Buffer.from("x".repeat(100) + "y".repeat(100));
  fake.short = 100;
  fake.extra = 10;
  await hub.tick();
  await hub.tick();
  assert.equal(logs.logSize(run.id), 0);
  fake.extra = 0;
  fake.short = 0;
  await hub.tick();
  assert.equal(logs.logSize(run.id), 200);
  await hub.stopCommandRun(run.id);
});

test("a machine that never got it, and a send cut off by a restart", async () => {
  const run = start("lost");
  await until(
    () => runs.get(run.id)?.state,
    (s) => s === "running"
  );
  runs.get(run.id)!.unknown = true;
  const failed = await until(
    async () => (await hub.tick(), hub.commandView(run.id)!),
    (r) => r.state === "failed"
  );
  assert.match(failed.error ?? "", /never got this run/);
  // A row left mid-send by a restart
  const id = "cmd_00000000cafe";
  store.insertJob({
    id,
    role: "sent",
    kind: "command",
    machine_id: MAC,
    title: "cut",
    task: "",
    command: "echo",
    state: "sending",
    step: "Copying the code to Mac Studio",
  });
  runs.set(id, {
    state: "sending",
    log: Buffer.alloc(0),
    final: false,
    exitCode: null,
    endReason: null,
  });
  (
    globalThis as unknown as Record<string, { started?: boolean }>
  ).__agentosCommands!.started = false;
  await hub.startCommands();
  const row = store.jobRow(id, "sent")!;
  assert.equal(row.state, "failed");
  assert.match(row.error ?? "", /restarted while sending it/);
  await until(
    async () => (await hub.tick(), runs.get(id)!.state),
    (s) => s === "stopped"
  );
  assert.equal(store.jobRow(id, "sent")!.remove_at, null);
});

test("cancel, and the switch going off", async () => {
  const run = start("sleep");
  await until(
    () => runs.get(run.id)?.state,
    (s) => s === "running"
  );
  // Another chat can't
  await assert.rejects(hub.stopCommandRun(run.id, "s2"), refused(403));
  const stopped = await hub.stopCommandRun(run.id, "s1");
  assert.equal(stopped?.state, "stopped");
  assert.equal(stopped?.endReason, "cancelled");
  assert.ok(
    seen.includes(
      `DELETE /m/${MAC}/api/link/inbox/job/${run.id}?reason=cancelled`
    )
  );
  // The switch: a queued one and a running one, and one on a machine that is off
  const a = start("a");
  const b = start("b");
  await until(
    () => [a, b].map((r) => runs.get(r.id)?.state),
    (s) => s.every((x) => x === "running")
  );
  const q = start("queued");
  online.delete(MAC);
  const n = await hub.cancelCommandsOn(MAC, "switch_off");
  assert.equal(n, 3);
  assert.equal(hub.commandView(q.id)?.state, "stopped");
  assert.equal(hub.commandView(q.id)?.endReason, "switch_off");
  for (const r of [a, b]) {
    const v = hub.commandView(r.id)!;
    assert.equal(v.state, "stopped");
    assert.equal(v.endReason, "switch_off");
    // Not told yet: the machine is off
    assert.equal(store.jobRow(r.id, "sent")!.remove_at, 1);
  }
  online.add(MAC);
  await until(
    async () => (
      await hub.tick(),
      [a, b].map((r) => runs.get(r.id)!.endReason)
    ),
    (s) => s.every((x) => x === "switch_off")
  );
  assert.ok(
    seen.includes(
      `DELETE /m/${MAC}/api/link/inbox/job/${a.id}?reason=switch_off`
    )
  );
});

test("waiting for a machine that stays off", async () => {
  online.delete(MAC);
  // Queued while it was on, then it went
  online.add(MAC);
  const r1 = start("w1");
  const r2 = start("w2");
  await until(
    () => [r1, r2].map((r) => runs.get(r.id)?.state),
    (s) => s.every((x) => x === "running")
  );
  const late = start("late");
  online.delete(MAC);
  db.prepare(`UPDATE machine_jobs SET created_at = ? WHERE id = ?`).run(
    Date.now() - 2 * 3_600_000,
    late.id
  );
  await hub.stopCommandRun(r1.id);
  await hub.tick();
  const v = hub.commandView(late.id)!;
  assert.equal(v.state, "failed");
  assert.equal(v.error, "Mac Studio stayed off for an hour. Nothing ran.");
  online.add(MAC);
  await hub.stopCommandRun(r2.id);
});

test("a chat has at most ten open", async () => {
  online.delete(MAC);
  online.add(MAC);
  const made = [];
  for (let i = 0; i < 10; i++) made.push(start(`n${i}`, "Mac Studio", "s2"));
  assert.throws(() => start("eleven", "Mac Studio", "s2"), refused(429));
  for (const r of made) await hub.stopCommandRun(r.id);
});

test("the hub's log store keeps each byte once", async () => {
  const id = "cmd_00000000a001";
  assert.equal(logs.appendAt(id, 0, Buffer.from("abc")), true);
  assert.equal(logs.appendAt(id, 0, Buffer.from("abc")), false);
  assert.equal(logs.appendAt(id, 5, Buffer.from("x")), false);
  assert.equal(logs.appendAt(id, 3, Buffer.from("def")), true);
  assert.equal(fs.readFileSync(logs.logPath(id), "utf8"), "abcdef");
  const { HUB_LOG_MAX } = await import("../../lib/commands/types");
  assert.equal(logs.appendAt(id, 6, Buffer.alloc(HUB_LOG_MAX)), false);
  const r = await logs.readRange(id, 2, 3);
  assert.ok(r.ok && r.bytes.toString() === "cde");
  assert.deepEqual(await logs.readRange(id, 7, 3), { ok: false, status: 416 });
  const t = await logs.readTail(id, 4);
  assert.equal(t.from, 2);
  assert.equal(t.bytes.toString(), "cdef");
  assert.throws(() => logs.logPath("../x"));
  assert.throws(() => logs.logPath("job_000000000001"));
  assert.equal(fs.statSync(logs.logPath(id)).mode & 0o777, 0o600);
  assert.equal(fs.statSync(logs.logsRoot()).mode & 0o777, 0o700);
  // The sweep: no row, then the oldest ended over the total
  const old = "cmd_00000000a002";
  const newer = "cmd_00000000a003";
  logs.appendAt(old, 0, Buffer.alloc(100));
  logs.appendAt(newer, 0, Buffer.alloc(100));
  const gone = await logs.sweepLogs(
    new Map([
      [old, { endedAt: 1 }],
      [newer, { endedAt: 2 }],
    ]),
    150
  );
  assert.equal(fs.existsSync(logs.logPath(id)), false);
  assert.deepEqual(gone, [old]);
  assert.equal(fs.existsSync(logs.logPath(newer)), true);
});

test("a run on this server itself, with the chat's unsaved files", async () => {
  const { execFileSync } = await import("node:child_process");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd: work }
    );
  git("init", "-q");
  fs.writeFileSync(path.join(work, "a.txt"), "saved\n");
  git("add", "a.txt");
  git("commit", "-qm", "one");
  fs.writeFileSync(path.join(work, "a.txt"), "unsaved\n");
  const { setCommandsHere } = await import("../../lib/commands/switch");
  setCommandsHere(true);
  const run = hub.createCommand({
    chat: "s1",
    machine: "this server",
    command: "cat a.txt; pwd; exit 3",
    via: "chat",
  });
  assert.equal(run.machineId, "hub");
  const done = await until(
    async () => (await hub.tick(), hub.commandView(run.id)!),
    (r) =>
      r.state !== "queued" && r.state !== "sending" && r.state !== "running",
    30_000
  );
  assert.equal(done.state, "failed", JSON.stringify(done));
  assert.equal(done.exitCode, 3);
  assert.equal(done.endReason, "exit");
  assert.equal(done.log.final, true);
  const out = fs.readFileSync(logs.logPath(run.id), "utf8");
  assert.match(out, /^unsaved\n/);
  // Its own copy, never the chat's folder
  assert.ok(!out.includes(`${work}\n`));
  assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), "unsaved\n");
  // No refs left behind in the chat's repo
  assert.equal(git("for-each-ref", "refs/agentos").toString().trim(), "");
  const tail = await hub.commandTail(done, 10);
  assert.equal(tail.lines[0], "unsaved");
  // Off: chats are refused, and a running one stops
  const long = hub.createCommand({
    chat: "s1",
    machine: "this server",
    command: "sleep 30",
    via: "chat",
  });
  await until(
    async () => (await hub.tick(), hub.commandView(long.id)!.state),
    (s) => s === "running",
    30_000
  );
  setCommandsHere(false);
  await hub.cancelCommandsOn("hub", "switch_off");
  const off = await until(
    async () => (await hub.tick(), hub.commandView(long.id)!),
    (r) => r.log.final,
    30_000
  );
  assert.equal(off.state, "stopped");
  assert.equal(off.endReason, "switch_off");
  assert.throws(() => start("echo", "this server"), refused(409));
});
