/**
 * Telling the user a run ended (lib/runs/notify.ts): the rules for a
 * failed and a long run, once per run however many tickers ask, never for
 * a cancelled one, nothing with the flag off, and the switches' route.
 */

import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-runnotify-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
]) {
  delete process.env[key];
}

const HOST = "agent.example.com";
const MIN = 60_000;
let notify: typeof import("../../lib/runs/notify");
let flags: typeof import("../../lib/flags");
let history: typeof import("../../lib/push/history");
let db: import("better-sqlite3").Database;

before(async () => {
  notify = await import("../../lib/runs/notify");
  flags = await import("../../lib/flags");
  history = await import("../../lib/push/history");
  db = (await import("../../lib/db")).getDb();
  db.prepare(
    `INSERT INTO machines (id, name, public_key, status, created_at, agents) VALUES ('m_00000000000a', 'Mac Studio', 'k', 'approved', 1, 1)`
  ).run();
});

const row = (over: Record<string, unknown> = {}) => ({
  id: "cmd_0123456789ab",
  kind: "command" as const,
  title: "Widget tests",
  state: "failed" as const,
  created_at: 0,
  started_at: 10_000,
  ended_at: 10_000 + 2 * MIN,
  end_reason: "exit",
  end_stage: "run",
  machine_id: "m_00000000000a",
  changed: null,
  origin_session: "s1",
  ...over,
});

test("the rules: failed, long, never a cancelled run", () => {
  const on = { failed: true, long: false };
  const n = notify.runNotice(row(), "Mac Studio", on)!;
  assert.equal(n.title, "Failed: Widget tests · Mac Studio");
  assert.match(n.body, /after 2m 10s$/);
  assert.equal(n.sessionId, "s1");
  assert.equal(n.runId, "command:cmd_0123456789ab");
  assert.equal(
    notify.runNotice(row(), "M", { failed: false, long: false }),
    null
  );
  assert.equal(
    notify.runNotice(row({ state: "stopped" }), "M", {
      failed: true,
      long: true,
    }),
    null
  );
  // Done: only when long is on and it ran 5 minutes or more
  const done = row({ state: "done", ended_at: 10_000 + 6 * MIN });
  assert.equal(notify.runNotice(done, "M", on), null);
  const long = notify.runNotice(done, "Mac Studio", {
    failed: false,
    long: true,
  })!;
  assert.equal(long.title, "Finished: Widget tests · Mac Studio");
  assert.equal(long.body, "Took 6m 0s");
  assert.equal(
    notify.runNotice(row({ state: "done" }), "M", { failed: true, long: true }),
    null
  );
  // Failed after a long time: told when either switch is on
  assert.ok(
    notify.runNotice(row({ ended_at: 10_000 + 6 * MIN }), "M", {
      failed: false,
      long: true,
    })
  );
  // A job's
  const job = notify.runNotice(
    row({ id: "job_0123456789ab", kind: "agent", title: "Fix it" }),
    "Mac Studio",
    on
  )!;
  assert.equal(job.runId, "job:job_0123456789ab");
});

test("the switches are kept in their own file, 0600, with defaults", () => {
  assert.deepEqual(notify.readRunNotify(), { failed: true, long: false });
  notify.writeRunNotify({ long: true });
  assert.deepEqual(notify.readRunNotify(), { failed: true, long: true });
  assert.equal(fs.statSync(notify.runNotifyFile()).mode & 0o777, 0o600);
  notify.writeRunNotify({ long: false });
});

function insert(id: string, over: Record<string, unknown> = {}) {
  const now = Date.now();
  const v = {
    kind: "command",
    state: "failed",
    started_at: now - 3 * MIN,
    ended_at: now - MIN,
    log_meta: JSON.stringify({ dropped: 0, cutAt: null, final: true }),
    ...over,
  };
  db.prepare(
    `INSERT INTO machine_jobs (id, role, kind, machine_id, origin_session, title, task, command,
       state, created_at, started_at, ended_at, end_reason, log_meta)
     VALUES (?, 'sent', ?, 'm_00000000000a', 's1', 'Tests', '', 'npm test', ?, ?, ?, ?, 'exit', ?)`
  ).run(
    id,
    v.kind,
    v.state,
    now - 4 * MIN,
    v.started_at,
    v.ended_at,
    v.log_meta
  );
}

test("each end is told once, and only recent ones", async () => {
  flags.setFlags({ runs: true, machines: true });
  const sent: unknown[] = [];
  const send = async (m: unknown) => (sent.push(m), {});
  insert("cmd_00000000000a");
  insert("cmd_00000000000b", { state: "stopped" });
  insert("cmd_00000000000c", { ended_at: Date.now() - 20 * MIN });
  insert("cmd_00000000000d", {
    log_meta: JSON.stringify({ dropped: 0, cutAt: null, final: false }),
  });
  const before = history.listNotifications().items.length;
  assert.equal(notify.noticeRunEnds(Date.now(), send), 1);
  // Two tickers at once: the second finds it claimed
  assert.equal(notify.noticeRunEnds(Date.now(), send), 0);
  const after = history.listNotifications().items;
  assert.equal(after.length, before + 1);
  assert.equal(after[0].title, "Failed: Tests · Mac Studio");
  assert.equal(after[0].kind, "finished");
  // No channel is on: nothing is pushed
  assert.equal(sent.length, 0);
  // Its output all here now: told then
  db.prepare(
    `UPDATE machine_jobs SET log_meta = ? WHERE id = 'cmd_00000000000d'`
  ).run(JSON.stringify({ dropped: 0, cutAt: null, final: true }));
  assert.equal(notify.noticeRunEnds(Date.now(), send), 1);
  // The old one and the cancelled one: never
  const claimed = db
    .prepare(
      `SELECT id FROM machine_jobs WHERE notified_at IS NOT NULL ORDER BY id`
    )
    .all() as { id: string }[];
  assert.ok(!claimed.some((r) => r.id === "cmd_00000000000c"));
});

test("with Runs off, nothing is told, and turning it on never tells of what ended meanwhile", () => {
  flags.setFlags({ runs: false, machines: true });
  insert("cmd_00000000000e");
  const before = history.listNotifications().items.length;
  assert.equal(
    notify.noticeRunEnds(Date.now(), async () => ({})),
    0
  );
  const r = db
    .prepare(
      `SELECT notified_at FROM machine_jobs WHERE id = 'cmd_00000000000e'`
    )
    .get() as { notified_at: number | null };
  // Marked as passed by while off
  assert.notEqual(r.notified_at, null);
  flags.setFlags({ runs: true, machines: true });
  assert.equal(
    notify.noticeRunEnds(Date.now(), async () => ({})),
    0
  );
  assert.equal(history.listNotifications().items.length, before);
});

async function owner(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: HOST,
    origin: `https://${HOST}`,
    "sec-fetch-site": "same-origin",
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}`,
  };
}

test("the route: off with the flag, the user's page only, checked bodies", async () => {
  const route = await import("../../app/api/runs/notify/route");
  const req = (
    headers: Record<string, string>,
    method = "GET",
    body?: string
  ) =>
    new Request(`https://${HOST}/api/runs/notify`, { method, headers, body });
  flags.setFlags({ runs: false, machines: true });
  assert.equal((await route.GET(req(await owner()))).status, 404);
  assert.equal(
    (await route.PUT(req(await owner(), "PUT", '{"long":true}'))).status,
    404
  );
  flags.setFlags({ runs: true, machines: true });
  const who = await owner();
  assert.deepEqual(await (await route.GET(req(who))).json(), {
    failed: true,
    long: false,
    longMinutes: 5,
  });
  const agent = {
    ...who,
    "x-agentos-origin": "agent",
    "x-agentos-actor": "claude-s1",
  };
  assert.equal((await route.GET(req(agent))).status, 403);
  assert.equal(
    (await route.PUT(req(agent, "PUT", '{"long":true}'))).status,
    403
  );
  assert.equal((await route.GET(req({ host: "127.0.0.1:3011" }))).status, 403);
  assert.equal(
    (
      await route.PUT(
        req({ ...who, "x-agentos-from-machine": "m_00000000000a" }, "PUT", "{}")
      )
    ).status,
    403
  );
  // No origin on a write: refused
  const { origin: _o, ...noOrigin } = who;
  void _o;
  assert.equal(
    (await route.PUT(req(noOrigin, "PUT", '{"long":true}'))).status,
    403
  );
  for (const body of ['{"long":"yes"}', '{"other":true}', "[]", "nope"]) {
    assert.equal((await route.PUT(req(who, "PUT", body))).status, 400, body);
  }
  assert.equal(
    (
      await route.PUT(
        req(who, "PUT", JSON.stringify({ long: true, pad: "x".repeat(2000) }))
      )
    ).status,
    413
  );
  const ok = await route.PUT(req(who, "PUT", '{"long":true}'));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), {
    failed: true,
    long: true,
    longMinutes: 5,
  });
});
