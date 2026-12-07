/**
 * Labs' Automations with a store: Try it once (never moves the schedule,
 * counts no failure, marked as tried), a run's chat finishing (its summary
 * kept, the owner told by the automation's choice, once), the notification
 * choice through the routes, the guards on Try it once, and automation runs
 * on the Runs page. No push leaves: AGENTOS_DISABLE_PUSH and fake deps.
 */

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-auto-try-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.AGENTOS_DISABLE_PUSH = "1";
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;

const HOST = "agent.example.com";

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

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let list: { POST: Handler };
let one: { GET: Handler; PATCH: Handler };
let runRoute: { POST: Handler };
let flags: typeof import("../../lib/flags");
let dbm: typeof import("../../lib/db");
let runner: typeof import("../../lib/automations/runner");
let store: typeof import("../../lib/automations/store");
let runsServer: typeof import("../../lib/runs/server");
let runsPage: typeof import("../../lib/runs/page");
let chats: typeof import("../../lib/automations/chats");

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

before(async () => {
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    list = (await import("../../app/api/automations/route")) as never;
    one = (await import("../../app/api/automations/[id]/route")) as never;
    runRoute =
      (await import("../../app/api/automations/[id]/run/route")) as never;
    runner = await import("../../lib/automations/runner");
    store = await import("../../lib/automations/store");
    runsServer = await import("../../lib/runs/server");
    runsPage = await import("../../lib/runs/page");
    chats = await import("../../lib/automations/chats");
  } finally {
    console.log = log;
  }
  dbm
    .getDb()
    .prepare(
      `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', ?)`
    )
    .run(tmp);
  flags.setFlags({ automations: true });
});

after(() => {
  try {
    flags.setFlags({ automations: false });
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

interface Told {
  title: string;
  body: string;
  push: boolean | undefined;
  finish: boolean | undefined;
}

function fakeDeps(
  over: Partial<import("../../lib/automations/runner").RunnerDeps> = {}
) {
  const told: Told[] = [];
  let n = 0;
  let clock = Date.parse("2026-12-07T09:00:00Z");
  const deps: import("../../lib/automations/runner").RunnerDeps = {
    store: store.automationStore(dbm.getDb()),
    now: () => clock,
    timeZone: () => "Europe/London",
    machine: () => ({ ok: true }),
    lastRunWorking: () => false,
    start: async (a) => ({ sessionId: `chat-${++n}`, name: a.name }),
    tell: (notice, _sessionId, push, finish) =>
      told.push({ ...notice, push, finish }),
    ...over,
  };
  return {
    deps,
    told,
    set: (t: number) => {
      clock = t;
    },
  };
}

function fresh(extra: Record<string, unknown> = {}) {
  const s = store.automationStore(dbm.getDb());
  dbm.getDb().prepare(`DELETE FROM automation_runs`).run();
  for (const a of s.list()) s.remove(a.id);
  return s.insert(
    {
      name: "Morning PRs",
      prompt: "Look at the open pull requests. Change nothing.",
      target: "hub",
      projectId: "p1",
      projectName: "Harbor",
      schedule: { kind: "weekdays", time: "08:00" },
      permission: "manual",
      notify: "failed",
      enabled: true,
      ...extra,
    } as never,
    Date.parse("2026-12-08T08:00:00Z")
  );
}

test("Try it once: runs now, its schedule stays, marked as tried", async () => {
  const a = fresh();
  const f = fakeDeps();
  const r = await runner.runNow(a.id, f.deps);
  assert.ok(r.ok);
  const after = f.deps.store.get(a.id)!;
  assert.equal(after.nextRunAt, a.nextRunAt);
  assert.equal(after.enabled, true);
  assert.equal(after.running, false);
  const runs = f.deps.store.runs(a.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].via, "now");
  assert.equal(runs[0].dueAt, null);
  assert.equal(runs[0].state, "started");
  // A scheduled pass before its slot starts nothing more
  assert.equal((await runner.automationsPass(f.deps)).started, 0);
});

test("Try it once: failures never count towards pausing it", async () => {
  const a = fresh();
  const f = fakeDeps({
    start: async () => {
      throw new Error("its project isn't on this server any more");
    },
  });
  for (let i = 0; i < 4; i++) assert.ok((await runner.runNow(a.id, f.deps)).ok);
  const after = f.deps.store.get(a.id)!;
  assert.equal(after.enabled, true);
  assert.equal(after.failures, 0);
  assert.equal(after.pausedWhy, null);
  assert.equal(after.nextRunAt, a.nextRunAt);
  assert.equal(f.told.length, 4);
  assert.ok(f.told.every((t) => t.title.endsWith("(tried by you)")));
  // Its choice is "failed": each failure may push
  assert.ok(f.told.every((t) => t.push === true));
  assert.ok(!f.told.some((t) => t.title.startsWith("Automation paused")));
});

test("a failure under Never is kept in the history, never pushed", async () => {
  const a = fresh({ notify: "never" });
  const f = fakeDeps({
    start: async () => {
      throw new Error("nope");
    },
  });
  await runner.runNow(a.id, f.deps);
  assert.equal(f.told.length, 1);
  assert.equal(f.told[0].push, false);
});

test("its chat finishing ends the run once, keeps the summary, tells by its choice", async () => {
  const a = fresh({ notify: "something" });
  const f = fakeDeps();
  const started = await runner.runNow(a.id, f.deps);
  assert.ok(started.ok);
  const chat = started.ok ? started.run.sessionId! : "";
  assert.equal(chats.automationChat(chat), true);
  assert.equal(chats.automationChat("someone-else"), false);
  f.set(Date.parse("2026-12-07T09:03:00Z"));
  const done = runner.finishChat(chat, "done", '"Nothing to report."', f.deps);
  assert.equal(done?.state, "done");
  assert.equal(done?.summary, '"Nothing to report."');
  assert.equal(done?.line, "Finished");
  assert.equal(done?.finishedAt, Date.parse("2026-12-07T09:03:00Z"));
  // Nothing to say: in the history, not pushed
  assert.equal(f.told.length, 1);
  assert.equal(f.told[0].push, false);
  assert.equal(f.told[0].finish, true);
  // A second edge for the same chat: nothing
  assert.equal(runner.finishChat(chat, "done", "again", f.deps), null);
  assert.equal(f.told.length, 1);

  const second = await runner.runNow(a.id, f.deps);
  const chat2 = second.ok ? second.run.sessionId! : "";
  runner.finishChat(chat2, "done", "PR #12 waits on you\nPR #14 fails", f.deps);
  assert.equal(f.told.length, 2);
  assert.equal(f.told[1].push, true);
  assert.equal(
    f.told[1].title,
    "Automation finished: Morning PRs (tried by you)"
  );
  assert.equal(f.told[1].body, "PR #12 waits on you\nPR #14 fails");
});

test("its chat going away with no reply is a failure; a schedule run is not tried", async () => {
  const a = fresh({ notify: "failed" });
  const f = fakeDeps();
  dbm
    .getDb()
    .prepare(`UPDATE automations SET next_run_at = ? WHERE id = ?`)
    .run(f.deps.now() - 1000, a.id);
  assert.equal((await runner.automationsPass(f.deps)).started, 1);
  const chat = f.deps.store.runs(a.id)[0].sessionId!;
  const gone = runner.finishChat(chat, "gone", null, f.deps);
  assert.equal(gone?.state, "failed");
  assert.equal(gone?.line, runner.GONE_LINE);
  assert.equal(f.told.length, 1);
  assert.equal(f.told[0].title, "Automation failed: Morning PRs");
  assert.equal(f.told[0].push, true);
  // The chat's failure after its start doesn't count against the schedule
  assert.equal(f.deps.store.get(a.id)!.failures, 0);
});

test("the routes: the notification choice is saved and read back", async () => {
  fresh();
  const o = await owner();
  const res = await list.POST(
    req("/api/automations", "POST", o, {
      name: "Digest",
      prompt: "Summarise the failed runs.",
      projectId: "p1",
      schedule: { kind: "interval", every: 30 },
      notify: "something",
    })
  );
  assert.equal(res.status, 201);
  const made = (await res.json()).automation;
  assert.equal(made.notify, "something");
  assert.deepEqual(made.schedule, {
    kind: "interval",
    time: "00:00",
    every: 30,
  });
  assert.ok(made.nextRunAt);
  const changed = await one.PATCH(
    req(`/api/automations/${made.id}`, "PATCH", o, { notify: "never" }),
    ctx(made.id)
  );
  assert.equal((await changed.json()).automation.notify, "never");
  const bad = await one.PATCH(
    req(`/api/automations/${made.id}`, "PATCH", o, { notify: "loud" }),
    ctx(made.id)
  );
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, "notify");
});

test("Try it once is the owner's: a chat, a machine, the link or a script is refused", async () => {
  const a = fresh();
  const o = await owner();
  const tryIt = (headers: Record<string, string>) =>
    runRoute.POST(
      req(`/api/automations/${a.id}/run`, "POST", headers, {}),
      ctx(a.id)
    );
  const chat = await tryIt({
    host: "127.0.0.1:3011",
    "x-agentos-origin": "agent",
  });
  assert.equal(chat.status, 403);
  assert.equal((await chat.json()).code, "owner_only");
  const forged = await tryIt({ ...o, "x-agentos-origin": "agent" });
  assert.equal(forged.status, 403);
  const machine = await tryIt({
    ...o,
    "x-agentos-from-machine": "m_0123456789ab",
  });
  assert.equal(machine.status, 403);
  const link = await tryIt({ ...o, "x-agentos-link-proof": "x" });
  assert.equal(link.status, 403);
  const script = await tryIt({ host: "127.0.0.1:3011" });
  assert.equal(script.status, 403);
  // Nothing ran
  assert.equal(store.automationStore(dbm.getDb()).runs(a.id).length, 0);
  // Flag off: there is no such route
  flags.setFlags({ automations: false });
  try {
    assert.equal((await tryIt(o)).status, 404);
  } finally {
    flags.setFlags({ automations: true });
  }
});

test("Runs: each firing is an Automation run; a chat's own read never sees them", async () => {
  const a = fresh();
  const f = fakeDeps();
  await runner.runNow(a.id, f.deps);
  const query = {
    state: "all" as const,
    sources: ["automation" as const],
    project: null,
    machine: null,
    session: null,
    limit: 50,
    before: null,
    fresh: true,
  };
  const all = await runsServer.listRuns(query, { all: true });
  assert.equal(all.sources.automation, "ok");
  assert.equal(all.runs.length, 1);
  const view = all.runs[0];
  assert.equal(view.source, "automation");
  assert.equal(view.title, "Morning PRs");
  assert.equal(view.trigger?.text, "Tried by you");
  assert.deepEqual(view.project, { id: "p1", name: "Harbor" });
  // "All kinds" includes it
  const every = await runsServer.listRuns(
    { ...query, sources: null },
    { all: true }
  );
  assert.ok(every.runs.some((r) => r.id === view.id));
  // A chat's tool: none of them
  const mine = await runsServer.listRuns(query, { agentSession: "chat-1" });
  assert.equal(mine.runs.length, 0);
  assert.equal(mine.sources.automation, "off");
  // Its page: one step, its chat
  const page = await runsPage.runPage(view.id);
  assert.ok(page);
  assert.equal(page!.run.id, view.id);
  assert.equal(page!.graph.columns[0].steps[0].name, "Its chat");
  assert.equal(await runsPage.runPage("automation:0"), null);
  assert.equal(await runsPage.runPage("automation:../1"), null);
  // Flag off: the source is off and the page is gone
  flags.setFlags({ automations: false });
  try {
    const off = await runsServer.listRuns(query, { all: true });
    assert.equal(off.sources.automation, "off");
    assert.equal(off.runs.length, 0);
    assert.equal(await runsPage.runPage(view.id), null);
  } finally {
    flags.setFlags({ automations: true });
  }
});
