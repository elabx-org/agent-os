import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-automations-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.AGENTOS_DISABLE_PUSH = "1";
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;

const HOST = "agent.example.com";
const MACHINE = "m_0123456789ab";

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
const agent = () => ({
  host: "127.0.0.1:3011",
  "x-agentos-origin": "agent",
  "x-agentos-actor": "claude-s1",
});
const forged = async () => ({ ...(await owner()), ...agent() });
const machine = async () => ({
  ...(await owner()),
  "x-agentos-from-machine": MACHINE,
});
const overLink = async () => ({
  ...(await owner()),
  "x-agentos-link-proof": "x",
});
const script = () => ({ host: "127.0.0.1:3011" });

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let list: { GET: Handler; POST: Handler };
let one: { GET: Handler; PATCH: Handler; DELETE: Handler };
let run: { POST: Handler };
let goals: { GET: Handler; POST: Handler };
let goalOne: { PATCH: Handler };
let flags: typeof import("../../lib/flags");
let dbm: typeof import("../../lib/db");
let runner: typeof import("../../lib/automations/runner");
let store: typeof import("../../lib/automations/store");
let goalRunner: typeof import("../../lib/goals/runner");
let goalStoreMod: typeof import("../../lib/goals/store");
let goalRules: typeof import("../../lib/goals/rules");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

function req(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: unknown
): Request {
  return new Request(`https://${HOST}${url}`, {
    method,
    headers:
      body === undefined
        ? headers
        : { ...headers, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json(res: Response) {
  return {
    status: res.status,
    body: (await res.json()) as Record<string, any>,
  };
}

const create = async (headers: Record<string, string>, body: unknown) =>
  json(await list.POST(req("/api/automations", "POST", headers, body)));
const readAll = async (headers: Record<string, string>) =>
  json(await list.GET(req("/api/automations", "GET", headers)));
const readOne = async (id: string, headers: Record<string, string>) =>
  json(await one.GET(req(`/api/automations/${id}`, "GET", headers), ctx(id)));
const patch = async (
  id: string,
  headers: Record<string, string>,
  body: unknown
) =>
  json(
    await one.PATCH(
      req(`/api/automations/${id}`, "PATCH", headers, body),
      ctx(id)
    )
  );
const remove = async (id: string, headers: Record<string, string>) =>
  json(
    await one.DELETE(req(`/api/automations/${id}`, "DELETE", headers), ctx(id))
  );
const runIt = async (id: string, headers: Record<string, string>) =>
  json(
    await run.POST(
      req(`/api/automations/${id}/run`, "POST", headers, {}),
      ctx(id)
    )
  );
const setGoal = async (headers: Record<string, string>, body: unknown) =>
  json(await goals.POST(req("/api/goals", "POST", headers, body)));
const readGoal = async (sessionId: string, headers: Record<string, string>) =>
  json(
    await goals.GET(req(`/api/goals?sessionId=${sessionId}`, "GET", headers))
  );
const goalAction = async (
  id: string,
  headers: Record<string, string>,
  action: string
) =>
  json(
    await goalOne.PATCH(
      req(`/api/goals/${id}`, "PATCH", headers, { action }),
      ctx(id)
    )
  );

const good = {
  name: "Morning pull request summary",
  prompt: "Look at every open pull request. Change nothing.",
  projectId: "p1",
  schedule: { kind: "weekdays", time: "08:00" },
};

before(async () => {
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    list = (await import("../../app/api/automations/route")) as never;
    one = (await import("../../app/api/automations/[id]/route")) as never;
    run = (await import("../../app/api/automations/[id]/run/route")) as never;
    goals = (await import("../../app/api/goals/route")) as never;
    goalOne = (await import("../../app/api/goals/[id]/route")) as never;
    runner = await import("../../lib/automations/runner");
    store = await import("../../lib/automations/store");
    goalRunner = await import("../../lib/goals/runner");
    goalStoreMod = await import("../../lib/goals/store");
    goalRules = await import("../../lib/goals/rules");
  } finally {
    console.log = log;
  }
  const db = dbm.getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', ?)`
  ).run(tmp);
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, agent_type, permission_mode)
     VALUES ('s1', 'Toolbar fix', 'claude-s1', ?, 'p1', 'claude', 'manual'),
            ('s2', 'Full chat', 'claude-s2', ?, 'p1', 'claude', 'bypassPermissions'),
            ('s3', 'Codex chat', 'codex-s3', ?, 'p1', 'codex', NULL),
            ('s4', 'Another', 'claude-s4', ?, 'p1', 'claude', 'acceptEdits')`
  ).run(tmp, tmp, tmp, tmp);
  db.prepare(
    `INSERT INTO machines (id, name, public_key, status, created_at, agents)
     VALUES (?, 'Mac Studio', 'key', 'approved', 1, 1),
            ('m_aaaaaaaaaaaa', 'Old Mac', 'key2', 'approved', 1, 0)`
  ).run(MACHINE);
  flags.setFlags({ automations: true });
});

after(() => {
  try {
    flags.setFlags({ automations: false });
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("flag off: every route is 404 for everyone, and nothing is written", async () => {
  flags.setFlags({ automations: false });
  try {
    const o = await owner();
    const id = "auto_0123456789ab";
    assert.equal((await readAll(o)).status, 404);
    assert.equal((await create(o, good)).status, 404);
    assert.equal((await create(agent(), good)).status, 404);
    assert.equal((await readOne(id, o)).status, 404);
    assert.equal((await patch(id, o, { enabled: true })).status, 404);
    assert.equal((await runIt(id, o)).status, 404);
    assert.equal((await remove(id, o)).status, 404);
    assert.equal((await readGoal("s1", o)).status, 404);
    assert.equal(
      (
        await setGoal(o, {
          sessionId: "s1",
          text: "x",
          maxTurns: 2,
          maxMinutes: 30,
          usageCeiling: 80,
        })
      ).status,
      404
    );
    assert.equal((await goalAction("goal_0123456789ab", o, "end")).status, 404);
    const n = dbm
      .getDb()
      .prepare(`SELECT COUNT(*) AS n FROM automations`)
      .get() as { n: number };
    assert.equal(n.n, 0);
  } finally {
    flags.setFlags({ automations: true });
  }
});

test("chats, linked machines and the link are refused everywhere, reading too", async () => {
  const id = "auto_0123456789ab";
  for (const who of [
    agent(),
    await forged(),
    await machine(),
    await overLink(),
  ]) {
    const label = JSON.stringify(who).slice(0, 80);
    assert.equal((await readAll(who)).status, 403, label);
    assert.equal((await create(who, good)).status, 403, label);
    assert.equal((await readOne(id, who)).status, 403, label);
    assert.equal(
      (await patch(id, who, { permission: "acceptEdits" })).status,
      403,
      label
    );
    assert.equal((await runIt(id, who)).status, 403, label);
    assert.equal((await remove(id, who)).status, 403, label);
    assert.equal((await readGoal("s1", who)).status, 403, label);
    assert.equal(
      (
        await setGoal(who, {
          sessionId: "s1",
          text: "x",
          maxTurns: 2,
          maxMinutes: 30,
          usageCeiling: 80,
        })
      ).status,
      403,
      label
    );
  }
  const chat = await create(agent(), good);
  assert.equal(chat.body.code, "owner_only");
  const mac = await create(await machine(), good);
  assert.equal(mac.body.code, "machine");
  // A local script with no proof: told to get one
  const s = await create(script(), good);
  assert.equal(s.status, 403);
  assert.equal(s.body.error, "user_only");
  const n = dbm
    .getDb()
    .prepare(`SELECT COUNT(*) AS n FROM automations`)
    .get() as { n: number };
  assert.equal(n.n, 0);
});

test("the owner creates, reads, changes and deletes; never Full access", async () => {
  const o = await owner();
  const made = await create(o, good);
  assert.equal(made.status, 201);
  const a = made.body.automation;
  assert.match(a.id, /^auto_[0-9a-f]{12}$/);
  assert.equal(a.enabled, true);
  assert.equal(a.permission, "manual");
  assert.equal(a.projectName, "Harbor");
  assert.ok(typeof a.nextRunAt === "number" && a.nextRunAt > Date.now());

  const full = await create(o, { ...good, permission: "bypassPermissions" });
  assert.equal(full.status, 400);
  assert.equal(full.body.code, "full_access");
  const auto = await create(o, { ...good, autoApprove: true });
  assert.equal(auto.body.code, "full_access");
  const raise = await patch(a.id, o, { permission: "bypassPermissions" });
  assert.equal(raise.status, 400);
  assert.equal(raise.body.code, "full_access");
  // A linked machine's run asks first; one that doesn't allow chats is refused
  const mac = await create(o, {
    ...good,
    target: MACHINE,
    permission: "acceptEdits",
  });
  assert.equal(mac.body.code, "machine_permission");
  const old = await create(o, { ...good, target: "m_aaaaaaaaaaaa" });
  assert.equal(old.body.code, "target");
  const noProject = await create(o, { ...good, projectId: "nope" });
  assert.equal(noProject.body.code, "project");
  const onMac = await create(o, {
    ...good,
    target: MACHINE,
    projectId: "mp1",
    projectName: "<b>feather</b>",
  });
  assert.equal(onMac.status, 201);
  assert.equal(onMac.body.automation.projectName, "<b>feather</b>");

  const all = await readAll(o);
  assert.equal(all.status, 200);
  assert.equal(all.body.automations.length, 2);
  assert.equal(typeof all.body.timeZone, "string");
  assert.deepEqual(all.body.week, { started: 0, failed: 0, skipped: 0 });

  const off = await patch(a.id, o, { enabled: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.automation.enabled, false);
  assert.equal(off.body.automation.nextRunAt, null);
  const on = await patch(a.id, o, {
    enabled: true,
    permission: "acceptEdits",
    schedule: { kind: "weekly", time: "09:00", day: 1 },
  });
  assert.equal(on.body.automation.permission, "acceptEdits");
  assert.equal(on.body.automation.schedule.kind, "weekly");
  assert.ok(on.body.automation.nextRunAt > Date.now());

  const detail = await readOne(a.id, o);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.runs, []);

  assert.equal((await remove(onMac.body.automation.id, o)).status, 200);
  assert.equal((await readOne(onMac.body.automation.id, o)).status, 404);
  assert.equal((await readOne("../x", o)).status, 404);
});

/** The runner with a pretend world: a clock, starts that answer as told */
function fakeDeps(
  over: Partial<import("../../lib/automations/runner").RunnerDeps> = {}
) {
  const told: { title: string; body: string }[] = [];
  const started: string[] = [];
  let clock = Date.parse("2026-12-04T08:00:30Z");
  const deps: import("../../lib/automations/runner").RunnerDeps = {
    store: store.automationStore(dbm.getDb()),
    now: () => clock,
    timeZone: () => "Europe/London",
    machine: () => ({ ok: true }),
    lastRunWorking: () => false,
    start: async (a) => {
      started.push(a.id);
      return { sessionId: `chat-${started.length}`, name: a.name };
    },
    tell: (n) => told.push(n),
    ...over,
  };
  return {
    deps,
    told,
    started,
    set: (t: number) => {
      clock = t;
    },
  };
}

function freshAutomation(
  nextRunAt: number,
  extra: Record<string, unknown> = {}
) {
  const s = store.automationStore(dbm.getDb());
  dbm.getDb().prepare(`DELETE FROM automation_runs`).run();
  for (const a of s.list()) s.remove(a.id);
  const a = s.insert(
    {
      name: "Nightly",
      prompt: "Build it",
      target: "hub",
      projectId: "p1",
      projectName: "Harbor",
      schedule: { kind: "weekdays", time: "08:00" },
      permission: "manual",
      enabled: true,
      ...extra,
    } as never,
    nextRunAt
  );
  return a;
}

test("a due run starts one chat, once, even with two passes at the same time", async () => {
  const due = Date.parse("2026-12-04T08:00:00Z");
  const a = freshAutomation(due);
  const f = fakeDeps({
    start: async (x) => {
      await new Promise((r) => setTimeout(r, 20));
      f.started.push(x.id);
      return { sessionId: "chat-1", name: x.name };
    },
  });
  const [r1, r2] = await Promise.all([
    runner.automationsPass(f.deps),
    runner.automationsPass(f.deps),
  ]);
  assert.equal(r1.started + r2.started, 1);
  assert.deepEqual(f.started, [a.id]);
  const after = f.deps.store.get(a.id)!;
  assert.equal(
    new Date(after.nextRunAt!).toISOString(),
    "2026-12-07T08:00:00.000Z"
  );
  assert.equal(after.running, false);
  const runs = f.deps.store.runs(a.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].state, "started");
  assert.equal(runs[0].sessionId, "chat-1");
  assert.equal(runs[0].line, "Chat started: Nightly");
  // The next pass: nothing until Monday
  assert.equal((await runner.automationsPass(f.deps)).started, 0);
});

test("missed while down: one late run within 2 hours, one skip after, never a burst", async () => {
  const a = freshAutomation(Date.parse("2026-11-30T08:00:00Z"));
  const f = fakeDeps();
  f.set(Date.parse("2026-12-04T12:00:00Z"));
  const r = await runner.automationsPass(f.deps);
  assert.deepEqual(r, { started: 0, failed: 0, skipped: 1, waiting: 0 });
  assert.equal(f.started.length, 0);
  const runs = f.deps.store.runs(a.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].line, "Skipped: AgentOS wasn't running at 08:00");
  assert.equal(f.told[0].title, "Automation skipped: Nightly");
  assert.equal(
    new Date(f.deps.store.get(a.id)!.nextRunAt!).toISOString(),
    "2026-12-07T08:00:00.000Z"
  );
  // Back within the wait: runs once, late, saying so
  const b = freshAutomation(Date.parse("2026-12-04T08:00:00Z"));
  const g = fakeDeps();
  g.set(Date.parse("2026-12-04T08:52:00Z"));
  await runner.automationsPass(g.deps);
  assert.equal(g.started.length, 1);
  assert.equal(
    g.deps.store.runs(b.id)[0].line,
    "Chat started: Nightly. Missed 08:00, ran at 08:52"
  );
});

test("an offline machine waits, then the run is skipped and the owner told", async () => {
  const a = freshAutomation(Date.parse("2026-12-04T08:00:00Z"));
  const f = fakeDeps({
    machine: () => ({ ok: false, wait: true, why: "Mac Studio is offline" }),
  });
  assert.equal((await runner.automationsPass(f.deps)).waiting, 1);
  assert.equal(f.deps.store.get(a.id)!.waitWhy, "Mac Studio is offline");
  f.set(Date.parse("2026-12-04T10:00:31Z"));
  assert.equal((await runner.automationsPass(f.deps)).skipped, 1);
  assert.equal(
    f.deps.store.runs(a.id)[0].line,
    "Skipped after waiting 2 hours: Mac Studio is offline"
  );
  assert.equal(f.started.length, 0);
});

test("three failures in a row pause it, and the owner is told", async () => {
  const a = freshAutomation(Date.parse("2026-12-04T08:00:00Z"), {
    schedule: { kind: "daily", time: "08:00" },
  });
  const f = fakeDeps({
    start: async () => {
      throw new Error("its project isn't on this server any more");
    },
  });
  for (const day of ["04", "05", "06"]) {
    f.set(Date.parse(`2026-12-${day}T08:00:10Z`));
    const r = await runner.automationsPass(f.deps);
    assert.equal(r.failed, 1, day);
  }
  const after = f.deps.store.get(a.id)!;
  assert.equal(after.enabled, false);
  assert.equal(after.nextRunAt, null);
  assert.equal(
    after.pausedWhy,
    "Paused after 3 failures in a row: its project isn't on this server any more"
  );
  assert.ok(f.told.some((t) => t.title === "Automation paused: Nightly"));
  assert.equal(
    f.deps.store.runs(a.id)[0].line,
    "Failed: its project isn't on this server any more"
  );
});

test("Run now: the hourly cap, one at a time, refused while offline", async () => {
  const a = freshAutomation(Date.parse("2026-12-07T08:00:00Z"));
  const f = fakeDeps();
  for (let i = 0; i < 6; i++) {
    const r = await runner.runNow(a.id, f.deps);
    assert.ok(r.ok, `run ${i}`);
  }
  const capped = await runner.runNow(a.id, f.deps);
  assert.ok(!capped.ok);
  assert.ok(!capped.ok && capped.status === 429 && capped.code === "cap");
  // The cap holds a due run back too
  const s = f.deps.store;
  dbm
    .getDb()
    .prepare(`UPDATE automations SET next_run_at = ? WHERE id = ?`)
    .run(f.deps.now() - 1000, a.id);
  const pass = await runner.automationsPass(f.deps);
  assert.equal(pass.waiting, 1);
  assert.match(s.get(a.id)!.waitWhy ?? "", /^Automations started 6 chats/);

  const b = freshAutomation(Date.parse("2026-12-07T08:00:00Z"));
  const g = fakeDeps({
    machine: () => ({ ok: false, wait: true, why: "Mac Studio is offline" }),
  });
  const offline = await runner.runNow(b.id, g.deps);
  assert.ok(!offline.ok && offline.code === "offline");
  // A start in flight: a second is refused
  const h = fakeDeps();
  assert.ok(h.deps.store.claim(b.id, h.deps.now(), null));
  const busy = await runner.runNow(b.id, h.deps);
  assert.ok(!busy.ok && busy.code === "busy");
});

test("a start a restart cut off is failed, never tried again", () => {
  const a = freshAutomation(Date.parse("2026-12-07T08:00:00Z"));
  const s = store.automationStore(dbm.getDb());
  const t = Date.parse("2026-12-04T08:00:00Z");
  assert.ok(s.claim(a.id, t, null));
  s.addRun({
    automationId: a.id,
    via: "now",
    dueAt: null,
    startedAt: t,
    endedAt: null,
    state: "starting",
    target: "hub",
    sessionId: null,
    sessionName: null,
    line: "Starting",
  });
  assert.equal(s.settleStale(t + 60_000), 0);
  assert.equal(s.settleStale(t + 11 * 60_000), 1);
  assert.equal(s.runs(a.id)[0].state, "failed");
  assert.equal(s.get(a.id, t + 11 * 60_000)!.running, false);
});

test("goals: only on a Claude chat here, never Full access, one at a time", async () => {
  const o = await owner();
  const body = {
    sessionId: "s1",
    text: "Every layout test passes",
    maxTurns: 3,
    maxMinutes: 30,
    usageCeiling: 80,
  };
  const full = await setGoal(o, { ...body, sessionId: "s2" });
  assert.equal(full.status, 409);
  assert.equal(full.body.code, "full_access");
  assert.equal(
    (await setGoal(o, { ...body, sessionId: "s3" })).body.code,
    "not_claude"
  );
  assert.equal(
    (await setGoal(o, { ...body, sessionId: "nope" })).body.code,
    "no_chat"
  );
  assert.equal(
    (await setGoal(o, { ...body, maxTurns: 99 })).body.code,
    "turns"
  );
  assert.equal(
    (await setGoal(o, { ...body, usageCeiling: 100 })).body.code,
    "ceiling"
  );
  const made = await setGoal(o, body);
  assert.equal(made.status, 201);
  assert.equal(made.body.goal.state, "active");
  assert.equal(made.body.goal.turnsSent, 0);
  assert.equal((await setGoal(o, body)).body.code, "has_goal");
  const read = await readGoal("s1", o);
  assert.equal(read.body.goal.id, made.body.goal.id);

  const id = made.body.goal.id;
  assert.equal((await goalAction(id, o, "resume")).status, 409);
  assert.equal((await goalAction(id, o, "pause")).body.goal.state, "paused");
  assert.equal((await goalAction(id, o, "resume")).body.goal.state, "active");
  assert.equal((await goalAction(id, o, "explode")).status, 400);
  const ended = await goalAction(id, o, "end");
  assert.equal(ended.body.goal.state, "stopped");
  assert.equal(ended.body.goal.why, "you ended it");
  assert.equal((await goalAction(id, o, "dismiss")).status, 200);
  assert.equal((await readGoal("s1", o)).body.goal, null);
});

/** The goal runner with a pretend chat */
function fakeGoalDeps(
  over: Partial<import("../../lib/goals/runner").GoalDeps> = {}
) {
  const sent: string[] = [];
  const told: string[] = [];
  let clock = Date.now();
  const db = dbm.getDb();
  const deps: import("../../lib/goals/runner").GoalDeps = {
    store: goalStoreMod.goalStore(db),
    now: () => clock,
    getSession: (id) =>
      (db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(id) as never) ??
      null,
    running: async () => true,
    ready: async () => ({ ready: true, holdReason: null }),
    liveMode: () => null,
    transcript: async () => ({ lastUser: null, reply: null }),
    usage: async () => 40,
    send: async (_s, text) => {
      await new Promise((r) => setTimeout(r, 10));
      sent.push(text);
      return "sent";
    },
    tell: (n) => told.push(n.title),
    ...over,
  };
  return {
    deps,
    sent,
    told,
    set: (t: number) => (clock = t),
    now: () => clock,
  };
}

function freshGoal(sessionId: string, maxTurns = 3) {
  const db = dbm.getDb();
  db.prepare(`DELETE FROM goals`).run();
  return goalStoreMod.goalStore(db).insert({
    sessionId,
    text: "Every layout test passes",
    maxTurns,
    maxMs: 30 * 60_000,
    usageCeiling: 80,
  })!;
}

test("goals: a turn is written before it is typed; two looks never send it twice", async () => {
  const g = freshGoal("s4");
  const f = fakeGoalDeps();
  const [a, b] = await Promise.all([
    goalRunner.goalsPass(f.deps),
    goalRunner.goalsPass(f.deps),
  ]);
  assert.equal(a.sent + b.sent, 1);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0], /^AgentOS goal, turn 1 of 3\./);
  const after = f.deps.store.get(g.id)!;
  assert.equal(after.turnsSent, 1);
  // A restart: the next look finds turn 1 sent and waits for its answer
  assert.equal((await goalRunner.goalsPass(f.deps)).sent, 0);
  assert.equal(f.sent.length, 1);
});

test("goals: not ready after all gives the turn back; a send that throws stops it", async () => {
  const g = freshGoal("s4");
  const f = fakeGoalDeps({ send: async () => "not_ready" });
  await goalRunner.goalsPass(f.deps);
  assert.equal(f.deps.store.get(g.id)!.turnsSent, 0);
  assert.equal(f.deps.store.get(g.id)!.state, "active");
  const h = fakeGoalDeps({
    send: async () => {
      throw new Error("tmux");
    },
  });
  await goalRunner.goalsPass(h.deps);
  const stopped = h.deps.store.get(g.id)!;
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.stopKind, "send_failed");
  assert.deepEqual(h.told, ["Goal stopped: Another"]);
});

test("goals: Full access, a question, unread usage and the end marker stop it", async () => {
  // Full access, live: never driven
  let g = freshGoal("s4");
  let f = fakeGoalDeps({ liveMode: () => "bypassPermissions" });
  await goalRunner.goalsPass(f.deps);
  assert.equal(f.deps.store.get(g.id)!.stopKind, "full_access");
  assert.equal(f.sent.length, 0);
  // Asking
  g = freshGoal("s4");
  f = fakeGoalDeps({
    ready: async () => ({ ready: false, holdReason: "permission" }),
  });
  await goalRunner.goalsPass(f.deps);
  assert.equal(f.deps.store.get(g.id)!.stopKind, "asking");
  // Usage can't be read
  g = freshGoal("s4");
  f = fakeGoalDeps({ usage: async () => null });
  await goalRunner.goalsPass(f.deps);
  assert.equal(f.deps.store.get(g.id)!.stopKind, "usage_unknown");
  assert.equal(f.sent.length, 0);
  // Over the ceiling
  g = freshGoal("s4");
  f = fakeGoalDeps({ usage: async () => 85 });
  await goalRunner.goalsPass(f.deps);
  assert.equal(f.deps.store.get(g.id)!.stopKind, "usage");
  // Turn 1 answered with the marker: done
  g = freshGoal("s4");
  f = fakeGoalDeps();
  await goalRunner.goalsPass(f.deps);
  const sentAt = f.deps.store.get(g.id)!.lastSentAt!;
  const done = fakeGoalDeps({
    transcript: async () => ({
      lastUser: { text: f.sent[0], at: sentAt + 100 },
      reply: `All 46 pass.\n${goalRules.DONE_MARKER}`,
    }),
  });
  done.set(sentAt + 60_000);
  await goalRunner.goalsPass(done.deps);
  const reached = done.deps.store.get(g.id)!;
  assert.equal(reached.state, "done");
  assert.deepEqual(done.told, ["Goal reached: Another"]);
  assert.equal(done.sent.length, 0);
});

test("goals: the owner's message pauses it; nothing more is sent", async () => {
  const g = freshGoal("s4");
  const f = fakeGoalDeps();
  await goalRunner.goalsPass(f.deps);
  const sentAt = f.deps.store.get(g.id)!.lastSentAt!;
  const h = fakeGoalDeps({
    transcript: async () => ({
      lastUser: {
        text: "Stop and look at the header first",
        at: sentAt + 5000,
      },
      reply: "Looking.",
    }),
  });
  h.set(sentAt + 60_000);
  await goalRunner.goalsPass(h.deps);
  const paused = h.deps.store.get(g.id)!;
  assert.equal(paused.state, "paused");
  assert.equal(paused.why, goalRules.PAUSED_BY_MESSAGE);
  assert.equal(h.sent.length, 0);
  await goalRunner.goalsPass(h.deps);
  assert.equal(h.sent.length, 0);
});
