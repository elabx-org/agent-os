import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-coordinator-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.AGENTOS_DISABLE_PUSH = "1";
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;

const HOST = "agent.example.com";
const MAC = "m_0123456789ab";
const CLOSED = "m_aaaaaaaaaaaa";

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
/** A chat on this server, through the MCP tools */
const agent = (tmux = "claude-s1") => ({
  host: "127.0.0.1:3011",
  "x-agentos-origin": "agent",
  "x-agentos-actor": tmux,
});
const forged = async () => ({ ...(await owner()), ...agent() });
const machine = async () => ({
  ...(await owner()),
  "x-agentos-from-machine": MAC,
});
const overLink = async () => ({
  ...(await owner()),
  "x-agentos-link-proof": "x",
});
const script = () => ({ host: "127.0.0.1:3011" });

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let list: { GET: Handler; POST: Handler };
let one: { GET: Handler; PATCH: Handler; DELETE: Handler };
let tasks: { POST: Handler };
let oneTask: { PATCH: Handler };
let flags: typeof import("../../lib/flags");
let dbm: typeof import("../../lib/db");
let runner: typeof import("../../lib/coordinator/runner");
let storeMod: typeof import("../../lib/coordinator/store");

const ctx = (id: string, taskId?: string) => ({
  params: Promise.resolve(taskId ? { id, taskId } : { id }),
});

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

const create = async (h: Record<string, string>, body: unknown) =>
  json(await list.POST(req("/api/coordinator", "POST", h, body)));
const readAll = async (h: Record<string, string>, query = "") =>
  json(await list.GET(req(`/api/coordinator${query}`, "GET", h)));
const readOne = async (id: string, h: Record<string, string>) =>
  json(await one.GET(req(`/api/coordinator/${id}`, "GET", h), ctx(id)));
const patch = async (id: string, h: Record<string, string>, body: unknown) =>
  json(
    await one.PATCH(req(`/api/coordinator/${id}`, "PATCH", h, body), ctx(id))
  );
const remove = async (id: string, h: Record<string, string>) =>
  json(await one.DELETE(req(`/api/coordinator/${id}`, "DELETE", h), ctx(id)));
const add = async (id: string, h: Record<string, string>, body: unknown) =>
  json(
    await tasks.POST(
      req(`/api/coordinator/${id}/tasks`, "POST", h, body),
      ctx(id)
    )
  );
const change = async (
  id: string,
  taskId: string,
  h: Record<string, string>,
  body: unknown
) =>
  json(
    await oneTask.PATCH(
      req(`/api/coordinator/${id}/tasks/${taskId}`, "PATCH", h, body),
      ctx(id, taskId)
    )
  );

const good = {
  title: "Ship the closed layout fix",
  tasks: [
    { title: "Fix toolbar height in FoldMetrics" },
    { title: "Check every pose in the simulator", machine: MAC, after: [1] },
    { title: "Update release notes and README" },
  ],
};

before(async () => {
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    list = (await import("../../app/api/coordinator/route")) as never;
    one = (await import("../../app/api/coordinator/[id]/route")) as never;
    tasks =
      (await import("../../app/api/coordinator/[id]/tasks/route")) as never;
    oneTask =
      (await import("../../app/api/coordinator/[id]/tasks/[taskId]/route")) as never;
    runner = await import("../../lib/coordinator/runner");
    storeMod = await import("../../lib/coordinator/store");
  } finally {
    console.log = log;
  }
  const db = dbm.getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', ?)`
  ).run(tmp);
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, agent_type)
     VALUES ('s1', 'Ship the closed layout fix', 'claude-s1', ?, 'p1', 'claude'),
            ('s2', 'Another chat', 'claude-s2', ?, 'p1', 'claude')`
  ).run(tmp, tmp);
  db.prepare(
    `INSERT INTO machines (id, name, public_key, status, created_at, agents)
     VALUES (?, 'Mac Studio', 'key', 'approved', 1, 1),
            (?, 'Old Mac', 'key2', 'approved', 1, 0)`
  ).run(MAC, CLOSED);
  flags.setFlags({ coordinator: true });
});

after(() => {
  try {
    flags.setFlags({ coordinator: false });
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

const wipe = () => {
  const db = dbm.getDb();
  db.exec(`DELETE FROM coordinator_tasks; DELETE FROM coordinator_plans;`);
};

test("flag off: every route is 404 for everyone, and nothing is written", async () => {
  flags.setFlags({ coordinator: false });
  try {
    const o = await owner();
    const id = "plan_0123456789ab";
    const t = "task_0123456789ab";
    for (const who of [o, agent()]) {
      assert.equal((await readAll(who)).status, 404);
      assert.equal((await create(who, good)).status, 404);
      assert.equal((await readOne(id, who)).status, 404);
      assert.equal((await patch(id, who, { title: "x" })).status, 404);
      assert.equal(
        (await add(id, who, { tasks: [{ title: "x" }] })).status,
        404
      );
      assert.equal((await change(id, t, who, { title: "x" })).status, 404);
    }
    assert.equal((await remove(id, o)).status, 404);
    const n = dbm
      .getDb()
      .prepare(`SELECT COUNT(*) AS n FROM coordinator_plans`)
      .get() as { n: number };
    assert.equal(n.n, 0);
  } finally {
    flags.setFlags({ coordinator: true });
  }
});

test("linked machines, the link and plain scripts are refused, reading too", async () => {
  for (const who of [await machine(), await overLink()]) {
    assert.equal((await readAll(who)).status, 403);
    assert.equal((await create(who, good)).status, 403);
  }
  assert.equal((await readAll(script())).status, 403);
  assert.equal((await create(script(), good)).status, 403);
});

test("a chat makes its own plan; the owner reads it, other chats don't", async () => {
  wipe();
  const made = await create(agent(), good);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const plan = made.body.plan;
  assert.equal(plan.sessionId, "s1");
  assert.equal(plan.projectId, "p1");
  assert.equal(plan.slots, 2);
  assert.equal(plan.state, "running");
  assert.equal(plan.tasks.length, 3);
  assert.deepEqual(plan.tasks[1].dependsOn, [plan.tasks[0].id]);
  assert.equal(plan.tasks[1].machine, MAC);
  assert.ok(plan.tasks.every((t: any) => t.state === "queued"));

  const mine = await readAll(agent());
  assert.equal(mine.body.plans.length, 1);
  const theirs = await readAll(agent("claude-s2"));
  assert.equal(theirs.body.plans.length, 0);
  assert.equal((await readOne(plan.id, agent("claude-s2"))).status, 404);
  // An unknown actor sees nothing and can make nothing
  assert.equal((await readAll(agent("claude-nope"))).body.plans.length, 0);
  assert.equal((await create(agent("claude-nope"), good)).status, 403);

  const o = await owner();
  assert.equal((await readAll(o)).body.plans.length, 1);
  assert.equal((await readAll(o, "?sessionId=s2")).body.plans.length, 0);
  const got = await readOne(plan.id, o);
  assert.equal(got.status, 200);
  assert.deepEqual(got.body.delivered, []);
});

test("a chat can't plan for another chat, set slots, or use a closed machine", async () => {
  wipe();
  const other = await create(agent(), { ...good, sessionId: "s2" });
  assert.equal(other.status, 403);
  const slots = await create(agent(), { ...good, slots: 4 });
  assert.equal(slots.status, 403);
  const closed = await create(agent(), {
    title: "x",
    tasks: [{ title: "t", machine: CLOSED }],
  });
  assert.equal(closed.status, 400);
  assert.equal(closed.body.code, "machine");
  const unknown = await create(agent(), {
    title: "x",
    tasks: [{ title: "t", machine: "m_ffffffffffff" }],
  });
  assert.equal(unknown.status, 400);
  const forgedOwner = await create(await forged(), { ...good, slots: 3 });
  assert.equal(forgedOwner.status, 403);
});

test("plan_work again replaces the plan until a task is in flight", async () => {
  wipe();
  const first = await create(agent(), good);
  const id = first.body.plan.id;
  const again = await create(agent(), {
    title: "Smaller",
    tasks: [{ title: "Only one" }],
  });
  assert.equal(again.status, 200);
  assert.equal(again.body.replaced, true);
  assert.equal(again.body.plan.id, id);
  assert.equal(again.body.plan.title, "Smaller");
  assert.equal(again.body.plan.tasks.length, 1);
  const store = storeMod.coordStore();
  assert.ok(store.claimStart(store.get(id)!.tasks[0]));
  const busy = await create(agent(), good);
  assert.equal(busy.status, 409);
  assert.equal(busy.body.code, "in_flight");
});

test("pause, resume, stop, slots and delete are the owner's alone", async () => {
  wipe();
  const id = (await create(agent(), good)).body.plan.id;
  for (const body of [{ action: "pause" }, { slots: 3 }, { action: "stop" }]) {
    const r = await patch(id, agent(), body);
    assert.equal(r.status, 403, JSON.stringify(body));
    assert.equal(r.body.code, "owner_only");
  }
  assert.equal((await remove(id, agent())).status, 403);
  assert.equal((await patch(id, agent(), { title: "Renamed" })).status, 200);

  const o = await owner();
  const paused = await patch(id, o, { action: "pause" });
  assert.equal(paused.body.plan.paused, true);
  assert.equal((await patch(id, o, { action: "pause" })).status, 409);
  assert.equal(
    (await patch(id, o, { action: "resume" })).body.plan.paused,
    false
  );
  assert.equal((await patch(id, o, { slots: 4 })).body.plan.slots, 4);
  assert.equal((await patch(id, o, { slots: 5 })).status, 400);
  const stopped = await patch(id, o, { action: "stop" });
  assert.equal(stopped.body.plan.state, "stopped");
  assert.equal((await patch(id, o, { action: "resume" })).status, 409);
  // An ended plan takes no new tasks
  assert.equal(
    (await add(id, agent(), { tasks: [{ title: "late" }] })).status,
    409
  );
  // A page without its fresh proof is asked for one
  const stale = await patch(
    id,
    { host: HOST, "sec-fetch-site": "same-origin" },
    {
      action: "pause",
    }
  );
  assert.equal(stale.status, 403);
  assert.equal((await remove(id, o)).status, 200);
  assert.equal((await readOne(id, o)).status, 404);
});

test("add_task and update_task: the plan's chat or the owner", async () => {
  wipe();
  const plan = (await create(agent(), good)).body.plan;
  const added = await add(plan.id, agent(), {
    tasks: [
      { title: "Take closed layout screenshots", machine: MAC, after: [2] },
    ],
  });
  assert.equal(added.status, 201);
  assert.equal(added.body.plan.tasks.length, 4);
  assert.deepEqual(added.body.plan.tasks[3].dependsOn, [plan.tasks[1].id]);
  assert.equal(
    (await add(plan.id, agent("claude-s2"), { tasks: [{ title: "x" }] }))
      .status,
    404
  );

  const t = plan.tasks[2];
  const renamed = await change(plan.id, t.id, agent(), {
    title: "Release notes and README",
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.plan.tasks[2].title, "Release notes and README");
  assert.equal(
    (await change(plan.id, t.id, agent("claude-s2"), { title: "x" })).status,
    404
  );
  // Done only once it started
  assert.equal(
    (await change(plan.id, t.id, agent(), { state: "done" })).status,
    409
  );
  // Removing closes up the places
  const gone = await change(plan.id, t.id, await owner(), { remove: true });
  assert.equal(gone.status, 200);
  assert.equal(gone.body.plan.tasks.length, 3);
  assert.deepEqual(
    gone.body.plan.tasks.map((x: any) => x.position),
    [0, 1, 2]
  );
  // Over the limit
  const many = Array.from({ length: 20 }, (_, i) => ({ title: `t${i}` }));
  const over = await add(plan.id, agent(), { tasks: many });
  assert.equal(over.status, 409);
  // Not JSON
  const res = await tasks.POST(
    new Request(`https://${HOST}/api/coordinator/${plan.id}/tasks`, {
      method: "POST",
      headers: { ...agent(), "content-type": "text/plain" },
      body: "x",
    }),
    ctx(plan.id)
  );
  assert.equal(res.status, 415);
});

// ---- the runner, with a stand-in world ----

type Look = import("../../lib/coordinator/rules").WorkerLook;

function world(opts: {
  looks?: Map<string, Look>;
  machine?: (t: string) => import("../../lib/coordinator/rules").MachineCheck;
  fail?: (title: string) => string | null;
  now?: () => number;
  lead?: boolean;
}) {
  const started: { title: string; prompt: string; actor: string }[] = [];
  const told: string[] = [];
  let n = 0;
  const deps: import("../../lib/coordinator/runner").CoordinatorDeps = {
    store: storeMod.coordStore(),
    now: opts.now ?? Date.now,
    coordinator: (id) =>
      opts.lead === false
        ? null
        : id === "s1"
          ? { name: "Ship the closed layout fix", tmux: "claude-s1" }
          : null,
    machine: opts.machine ?? (() => ({ ok: true })),
    look: async (task) =>
      opts.looks?.get(task.title) ?? { kind: "working", line: null },
    start: async (_plan, task, prompt, lead) => {
      const why = opts.fail?.(task.title);
      if (why) throw new Error(why);
      started.push({ title: task.title, prompt, actor: lead.tmux });
      n++;
      return { sessionId: `w${n}`, name: task.title };
    },
    tell: (notice) => told.push(notice.title),
  };
  return { deps, started, told };
}

test("the runner starts two at a time, in order, after what they follow", async () => {
  wipe();
  const plan = (await create(agent(), good)).body.plan;
  const w = world({});
  const r = await runner.coordinatorPass(w.deps);
  assert.equal(r.started, 2);
  assert.deepEqual(
    w.started.map((s) => s.title),
    ["Fix toolbar height in FoldMetrics", "Update release notes and README"]
  );
  assert.ok(w.started.every((s) => s.actor === "claude-s1"));
  assert.match(w.started[0].prompt, /The owner answers your permission/);
  const after1 = storeMod.coordStore().get(plan.id)!;
  assert.deepEqual(
    after1.tasks.map((t) => t.state),
    ["working", "queued", "working"]
  );
  assert.equal(after1.starts, 2);
  assert.equal(after1.why, null);
  assert.equal(after1.tasks[0].worker?.sessionId, "w1");
  // A second look with both slots taken starts nothing more
  const again = await runner.coordinatorPass(w.deps);
  assert.equal(again.started, 0);
  assert.equal(
    storeMod.coordStore().get(plan.id)!.why,
    null,
    "the one queued task waits on task 1, not a slot"
  );
});

test("needs you, done and the next start, then the plan is done", async () => {
  wipe();
  let clock = 1_000_000;
  const plan = (await create(agent(), good)).body.plan;
  const looks = new Map<string, Look>();
  const w = world({ looks, now: () => clock });
  await runner.coordinatorPass(w.deps);
  clock += 60_000;
  looks.set("Fix toolbar height in FoldMetrics", {
    kind: "idle",
    replied: true,
    repliedAt: clock - 1000,
    summary: "Toolbar fixed, 4 files.",
  });
  looks.set("Update release notes and README", {
    kind: "needs_you",
    line: "Wants permission: Edit README.md",
  });
  await runner.coordinatorPass(w.deps);
  let p = storeMod.coordStore().get(plan.id)!;
  assert.equal(p.tasks[0].state, "done");
  assert.equal(p.tasks[0].result, "Toolbar fixed, 4 files.");
  assert.equal(p.tasks[2].state, "needs_you");
  assert.equal(p.tasks[2].line, "Wants permission: Edit README.md");
  // Task 2 followed task 1: it started in the freed slot, on the Mac
  assert.equal(p.tasks[1].state, "working");
  assert.equal(w.started.at(-1)!.title, "Check every pose in the simulator");

  clock += 60_000;
  const finished: Look = {
    kind: "idle",
    replied: true,
    repliedAt: clock,
    summary: "Done.",
  };
  looks.set("Check every pose in the simulator", finished);
  looks.set("Update release notes and README", finished);
  await runner.coordinatorPass(w.deps);
  p = storeMod.coordStore().get(plan.id)!;
  assert.equal(p.state, "done");
  assert.deepEqual(w.told, ["Plan done: Ship the closed layout fix"]);
});

test("pause holds new starts; workers already started keep going", async () => {
  wipe();
  const plan = (await create(agent(), good)).body.plan;
  const o = await owner();
  await patch(plan.id, o, { action: "pause" });
  const w = world({});
  assert.equal((await runner.coordinatorPass(w.deps)).started, 0);
  assert.equal(storeMod.coordStore().get(plan.id)!.why, "Paused");
  await patch(plan.id, o, { action: "resume" });
  assert.equal((await runner.coordinatorPass(w.deps)).started, 2);
  await patch(plan.id, o, { action: "stop" });
  assert.equal((await runner.coordinatorPass(w.deps)).started, 0);
});

test("a failed start stops its task with why, and frees the slot", async () => {
  wipe();
  const plan = (await create(agent(), good)).body.plan;
  const w = world({
    fail: (t) => (t.startsWith("Fix") ? "its project isn't here" : null),
  });
  const r = await runner.coordinatorPass(w.deps);
  assert.equal(r.failed, 1);
  const p = storeMod.coordStore().get(plan.id)!;
  assert.equal(p.tasks[0].state, "stopped");
  assert.equal(p.tasks[0].line, "It didn't start: its project isn't here");
  // Queued again by the coordinator, it gets a fresh worker
  const again = await change(plan.id, p.tasks[0].id, agent(), {
    state: "queued",
  });
  assert.equal(again.body.plan.tasks[0].state, "queued");
  assert.equal(again.body.plan.tasks[0].worker, null);
});

test("a machine that stopped allowing chats stops its task; offline waits", async () => {
  wipe();
  const plan = (
    await create(agent(), {
      title: "Mac only",
      tasks: [{ title: "On the Mac", machine: MAC }],
    })
  ).body.plan;
  const offline = world({
    machine: () => ({ ok: false, wait: true, why: "Mac Studio is offline" }),
  });
  await runner.coordinatorPass(offline.deps);
  let p = storeMod.coordStore().get(plan.id)!;
  assert.equal(p.tasks[0].state, "queued");
  assert.equal(p.why, "Mac Studio is offline");
  const refused = world({
    machine: () => ({ ok: false, wait: false, why: "Linked machines is off" }),
  });
  await runner.coordinatorPass(refused.deps);
  p = storeMod.coordStore().get(plan.id)!;
  assert.equal(p.tasks[0].state, "stopped");
  assert.equal(p.tasks[0].line, "Linked machines is off");
});

test("a worker deleted stops its task; the coordinator deleted stops the plan", async () => {
  wipe();
  const plan = (await create(agent(), good)).body.plan;
  const looks = new Map<string, Look>();
  const w = world({ looks });
  await runner.coordinatorPass(w.deps);
  looks.set("Fix toolbar height in FoldMetrics", { kind: "gone" });
  await runner.coordinatorPass(w.deps);
  let p = storeMod.coordStore().get(plan.id)!;
  assert.equal(p.tasks[0].state, "stopped");
  assert.equal(p.tasks[0].line, "Its chat was deleted");
  const leaderless = world({ lead: false });
  assert.equal((await runner.coordinatorPass(leaderless.deps)).ended, 1);
  p = storeMod.coordStore().get(plan.id)!;
  assert.equal(p.state, "stopped");
  assert.equal(p.why, "Its coordinator chat was deleted");
});

test("a start claimed before a restart is never started twice", async () => {
  wipe();
  let clock = 5_000_000;
  const plan = (
    await create(agent(), { title: "One", tasks: [{ title: "Only" }] })
  ).body.plan;
  const store = storeMod.coordStore();
  // Claimed, then the server went down before the chat was named
  assert.ok(store.claimStart(store.get(plan.id)!.tasks[0], clock));
  assert.equal(store.claimStart(store.get(plan.id)!.tasks[0], clock), false);
  const w = world({ now: () => clock });
  await runner.coordinatorPass(w.deps);
  assert.equal(w.started.length, 0);
  clock += 10 * 60_000;
  await runner.coordinatorPass(w.deps);
  const t = store.get(plan.id)!.tasks[0];
  assert.equal(t.state, "stopped");
  assert.equal(t.line, "It didn't start");
  assert.equal(w.started.length, 0);
});

test("the coordinator's done wins over the runner's stale read", async () => {
  wipe();
  const plan = (await create(agent(), good)).body.plan;
  const w = world({});
  await runner.coordinatorPass(w.deps);
  const store = storeMod.coordStore();
  const read = store.get(plan.id)!.tasks[0];
  await change(plan.id, read.id, agent(), { state: "done", result: "Merged" });
  // The runner's change from what it read before is dropped
  assert.equal(
    store.applyChange(read, { state: "needs_you", line: "x" }),
    false
  );
  const t = store.get(plan.id)!.tasks[0];
  assert.equal(t.state, "done");
  assert.equal(t.result, "Merged");
});
