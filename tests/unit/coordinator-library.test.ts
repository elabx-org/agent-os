/**
 * Coordinator chats, slice 2: the Library (POST /api/coordinator/deliver,
 * DELETE /api/coordinator/[id]/delivered/[itemId], what GET shows), and the
 * runner's lost-worker timeout and seen_at. Who may call each route:
 * deliver only a plan's worker chat on this server, for its own task;
 * remove only the owner's page.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-coord-lib-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.AGENTOS_DISABLE_PUSH = "1";
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;

const HOST = "agent.example.com";
const MAC = "m_0123456789ab";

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
const agent = (tmux: string) => ({
  host: "127.0.0.1:3011",
  "x-agentos-origin": "agent",
  "x-agentos-actor": tmux,
});
const COORD = "claude-s1";
const W1 = "claude-w1";
const W2 = "claude-w2";

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let list: { POST: Handler };
let one: { GET: Handler; DELETE: Handler };
let deliverRoute: { POST: Handler };
let removeRoute: { DELETE: Handler };
let flags: typeof import("../../lib/flags");
let dbm: typeof import("../../lib/db");
let runner: typeof import("../../lib/coordinator/runner");
let storeMod: typeof import("../../lib/coordinator/store");
let types: typeof import("../../lib/coordinator/types");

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

const deliver = async (h: Record<string, string>, body: unknown) =>
  json(
    await deliverRoute.POST(req("/api/coordinator/deliver", "POST", h, body))
  );
const readOne = async (id: string, h: Record<string, string>) =>
  json(
    await one.GET(req(`/api/coordinator/${id}`, "GET", h), {
      params: Promise.resolve({ id }),
    })
  );
const removeItem = async (
  id: string,
  itemId: string,
  h: Record<string, string>
) =>
  json(
    await removeRoute.DELETE(
      req(`/api/coordinator/${id}/delivered/${itemId}`, "DELETE", h),
      { params: Promise.resolve({ id, itemId }) }
    )
  );

const note = (title: string, text = "All poses checked") => ({
  kind: "note",
  title,
  note: text,
});

before(async () => {
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    list = (await import("../../app/api/coordinator/route")) as never;
    one = (await import("../../app/api/coordinator/[id]/route")) as never;
    deliverRoute =
      (await import("../../app/api/coordinator/deliver/route")) as never;
    removeRoute =
      (await import("../../app/api/coordinator/[id]/delivered/[itemId]/route")) as never;
    runner = await import("../../lib/coordinator/runner");
    storeMod = await import("../../lib/coordinator/store");
    types = await import("../../lib/coordinator/types");
  } finally {
    console.log = log;
  }
  const db = dbm.getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', ?)`
  ).run(tmp);
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, agent_type)
     VALUES ('s1', 'Coordinator', 'claude-s1', ?, 'p1', 'claude'),
            ('w1', 'Worker one', 'claude-w1', ?, 'p1', 'claude'),
            ('w2', 'Worker two', 'claude-w2', ?, 'p1', 'claude'),
            ('x9', 'Some other chat', 'claude-x9', ?, 'p1', 'claude')`
  ).run(tmp, tmp, tmp, tmp);
  db.prepare(
    `INSERT INTO machines (id, name, public_key, status, created_at, agents)
     VALUES (?, 'Mac Studio', 'key', 'approved', 1, 1)`
  ).run(MAC);
  flags.setFlags({ coordinator: true });
});

after(() => {
  try {
    flags.setFlags({ coordinator: false });
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

const wipe = () =>
  dbm
    .getDb()
    .exec(
      `DELETE FROM coordinator_delivered; DELETE FROM coordinator_tasks; DELETE FROM coordinator_plans;`
    );

/** A plan by the coordinator chat, its first two tasks started as w1, w2 */
async function planWithWorkers(
  tasks: { title: string; machine?: string }[] = [
    { title: "Check every pose" },
    { title: "Release notes" },
    { title: "Screenshots" },
  ]
) {
  const made = await json(
    await list.POST(
      req("/api/coordinator", "POST", agent(COORD), {
        title: "Ship the closed layout fix",
        tasks,
      })
    )
  );
  assert.equal(made.status, 201, JSON.stringify(made.body));
  let n = 0;
  await runner.coordinatorPass({
    store: storeMod.coordStore(),
    now: Date.now,
    coordinator: (id) =>
      id === "s1" ? { name: "Coordinator", tmux: COORD } : null,
    machine: () => ({ ok: true }),
    look: async () => ({ kind: "working", line: null }),
    start: async () => {
      n++;
      return { sessionId: `w${n}`, name: `Worker ${n}` };
    },
    tell: () => {},
  });
  return storeMod.coordStore().get(made.body.plan.id)!;
}

test("flag off: deliver and remove are 404 for everyone", async () => {
  flags.setFlags({ coordinator: false });
  try {
    assert.equal((await deliver(agent(W1), note("x"))).status, 404);
    assert.equal(
      (await removeItem("plan_0123456789ab", "dlv_0123456789ab", await owner()))
        .status,
      404
    );
  } finally {
    flags.setFlags({ coordinator: true });
  }
});

test("deliver: a worker for its own task; never the owner, the coordinator or another chat", async () => {
  wipe();
  const plan = await planWithWorkers();
  assert.equal(plan.tasks[0].worker?.sessionId, "w1");

  const mine = await deliver(agent(W1), note("Pose check"));
  assert.equal(mine.status, 201, JSON.stringify(mine.body));
  assert.equal(mine.body.item.version, 1);
  assert.equal(mine.body.item.taskId, plan.tasks[0].id);

  for (const who of [
    await owner(),
    agent(COORD),
    agent("claude-x9"),
    agent("claude-nope"),
  ]) {
    const r = await deliver(who, note("Pose check"));
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.code, "workers_only");
  }
  // A linked machine or the link: refused before anything is read
  const fromMac = await deliver(
    { ...agent(W1), "x-agentos-from-machine": MAC },
    note("x")
  );
  assert.equal(fromMac.status, 403);
  const link = await deliver(
    { ...agent(W1), "x-agentos-link-proof": "x" },
    note("x")
  );
  assert.equal(link.status, 403);
  const rows = storeMod.coordStore().delivered(plan.id);
  assert.equal(rows.length, 1);
});

test("deliver: the same title from the same task is its next version", async () => {
  wipe();
  const plan = await planWithWorkers();
  assert.equal((await deliver(agent(W1), note("Pose check"))).status, 201);
  const v2 = await deliver(agent(W1), {
    kind: "page",
    title: "pose  CHECK",
    url: "https://claude.ai/artifact/pose",
  });
  assert.equal(v2.status, 201);
  assert.equal(v2.body.item.version, 2);
  // Another task's same title is its own item
  const other = await deliver(agent(W2), note("Pose check"));
  assert.equal(other.body.item.version, 1);
  const third = await deliver(agent(W1), note("Pose check", "v3 text"));
  assert.equal(third.body.item.version, 3);

  const read = await readOne(plan.id, await owner());
  assert.equal(read.status, 200);
  const items = read.body.delivered.filter((d: any) => d.from === "worker");
  assert.equal(items.length, 2);
  const pose = items.find((d: any) => d.taskId === plan.tasks[0].id);
  assert.equal(pose.versions, 3);
  assert.equal(pose.kind, "note");
  assert.equal(pose.note, "v3 text");
  assert.deepEqual(
    pose.earlier.map((v: any) => [v.version, v.url]),
    [
      [2, "https://claude.ai/artifact/pose"],
      [1, null],
    ]
  );
  // The worker's own read of the plan isn't allowed: it isn't the plan's chat
  assert.equal((await readOne(plan.id, agent(W1))).status, 404);
});

test("deliver: bad bodies are refused; the limits hold", async () => {
  wipe();
  const plan = await planWithWorkers();
  const file = await deliver(agent(W1), {
    kind: "file",
    title: "App",
    path: "build/App.app",
  });
  // Its chat was started in AgentOS's own folder: nothing can come out of it
  assert.equal(file.status, 403);
  assert.equal(file.body.code, "file_outside");
  const http = await deliver(agent(W1), {
    kind: "page",
    title: "x",
    url: "http://example.com",
  });
  assert.equal(http.status, 400);
  const notJson = await deliverRoute.POST(
    new Request(`https://${HOST}/api/coordinator/deliver`, {
      method: "POST",
      headers: { ...agent(W1), "content-type": "text/plain" },
      body: "x",
    })
  );
  assert.equal(notJson.status, 415);

  for (let i = 0; i < types.VERSIONS_MAX; i++)
    assert.equal((await deliver(agent(W1), note("Log"))).status, 201);
  const over = await deliver(agent(W1), note("Log"));
  assert.equal(over.status, 409);
  assert.equal(over.body.code, "too_many_versions");

  // The plan's limit, every version counted
  const db = dbm.getDb();
  const insert = db.prepare(
    `INSERT INTO coordinator_delivered (id, plan_id, task_id, session_id, kind,
       title, title_key, version, ref, created_at)
     VALUES (?, ?, ?, 'w2', 'note', ?, ?, 1, 'x', 1)`
  );
  const have = storeMod.coordStore().delivered(plan.id).length;
  for (let i = have; i < types.DELIVERED_MAX; i++)
    insert.run(
      `dlv_${String(i).padStart(12, "0")}`,
      plan.id,
      plan.tasks[2].id,
      `Item ${i}`,
      `item ${i}`
    );
  const full = await deliver(agent(W2), note("One more"));
  assert.equal(full.status, 409);
  assert.equal(full.body.code, "too_many");
});

test("a queued task's chat, or one whose plan is gone, can't deliver", async () => {
  wipe();
  const plan = await planWithWorkers();
  // Deleted plan: its worker delivers nothing
  storeMod.coordStore().remove(plan.id);
  const r = await deliver(agent(W1), note("x"));
  assert.equal(r.status, 403);
  assert.equal(
    (
      dbm
        .getDb()
        .prepare(`SELECT COUNT(*) AS n FROM coordinator_delivered`)
        .get() as { n: number }
    ).n,
    0
  );
});

test("remove: the owner's page alone; every version goes; delete takes the rest", async () => {
  wipe();
  const plan = await planWithWorkers();
  await deliver(agent(W1), note("Pose check"));
  const v2 = (await deliver(agent(W1), note("Pose check"))).body.item;
  const keep = (await deliver(agent(W2), note("Notes"))).body.item;

  for (const who of [
    agent(COORD),
    agent(W1),
    { ...(await owner()), ...agent(COORD) },
  ]) {
    const r = await removeItem(plan.id, v2.id, who);
    assert.equal(r.status, 403, JSON.stringify(r.body));
  }
  assert.equal(
    (await removeItem(plan.id, v2.id, { ...(await owner()), cookie: "" }))
      .status,
    403
  );
  assert.equal(storeMod.coordStore().delivered(plan.id).length, 3);

  const o = await owner();
  assert.equal((await removeItem(plan.id, "dlv_zzz", o)).status, 404);
  assert.equal(
    (await removeItem("plan_ffffffffffff", v2.id, o)).body.code,
    "gone"
  );
  const ok = await removeItem(plan.id, v2.id, o);
  assert.equal(ok.status, 200);
  const left = storeMod.coordStore().delivered(plan.id);
  assert.deepEqual(
    left.map((r) => r.id),
    [keep.id]
  );
  assert.equal((await removeItem(plan.id, v2.id, o)).status, 404);
  // A title used again after removal starts over
  assert.equal(
    (await deliver(agent(W1), note("Pose check"))).body.item.version,
    1
  );

  // Deleting the plan takes its delivered items with it
  const del = await json(
    await one.DELETE(req(`/api/coordinator/${plan.id}`, "DELETE", o), {
      params: Promise.resolve({ id: plan.id }),
    })
  );
  assert.equal(del.status, 200);
  assert.equal(storeMod.coordStore().delivered(plan.id).length, 0);
});

test("runner: a linked machine's worker that can't be read stops after a while", async () => {
  wipe();
  const plan = await planWithWorkers([
    { title: "Check every pose", machine: MAC },
    { title: "Release notes" },
  ]);
  const t0 = plan.tasks[0];
  assert.equal(t0.state, "working");
  assert.equal(t0.seenAt, null);
  let clock = (t0.startedAt ?? 0) + 30_000;
  const looks = new Map<string, any>([
    [t0.title, { kind: "working", line: "Running tests" }],
  ]);
  const deps = {
    store: storeMod.coordStore(),
    now: () => clock,
    coordinator: (id: string) =>
      id === "s1" ? { name: "Coordinator", tmux: COORD } : null,
    machine: () => ({ ok: true as const }),
    look: async (task: any) =>
      looks.get(task.title) ?? { kind: "working", line: null },
    start: async () => ({ sessionId: "w9", name: null }),
    tell: () => {},
  };
  // Read well: seen now
  await runner.coordinatorPass(deps);
  let t = storeMod.coordStore().get(plan.id)!.tasks[0];
  assert.equal(t.seenAt, clock);
  const seenAt = clock;
  // Within a minute: not written again
  clock += 30_000;
  await runner.coordinatorPass(deps);
  t = storeMod.coordStore().get(plan.id)!.tasks[0];
  assert.equal(t.seenAt, seenAt);

  // Unreadable on an online machine: waits, then stops with why
  looks.set(t0.title, { kind: "unreadable" });
  clock = seenAt + types.WORKER_LOST_MS - 1;
  await runner.coordinatorPass(deps);
  assert.equal(storeMod.coordStore().get(plan.id)!.tasks[0].state, "working");
  clock = seenAt + types.WORKER_LOST_MS;
  await runner.coordinatorPass(deps);
  t = storeMod.coordStore().get(plan.id)!.tasks[0];
  assert.equal(t.state, "stopped");
  assert.match(t.line!, /couldn't be read/);
});

test("runner: deleted there (gone) stops at once; offline (unknown) waits", async () => {
  wipe();
  const plan = await planWithWorkers([
    { title: "Check every pose", machine: MAC },
    { title: "Screens", machine: MAC },
  ]);
  const clock = (plan.tasks[0].startedAt ?? 0) + 100 * 60_000;
  const looks = new Map<string, any>([
    ["Check every pose", { kind: "gone" }],
    ["Screens", { kind: "unknown" }],
  ]);
  await runner.coordinatorPass({
    store: storeMod.coordStore(),
    now: () => clock,
    coordinator: (id) =>
      id === "s1" ? { name: "Coordinator", tmux: COORD } : null,
    machine: () => ({ ok: true }),
    look: async (task) => looks.get(task.title),
    start: async () => ({ sessionId: "w9", name: null }),
    tell: () => {},
  });
  const tasks = storeMod.coordStore().get(plan.id)!.tasks;
  assert.equal(tasks[0].state, "stopped");
  assert.equal(tasks[0].line, "Its chat was deleted");
  assert.equal(tasks[1].state, "working");
});

// ---- the plan as a run on the Runs page (a read-only adapter) ----

test("Runs: a plan is listed as a run, its tasks as steps, opening its Work", async () => {
  wipe();
  const plan = await planWithWorkers();
  const db = dbm.getDb();
  db.prepare(
    `UPDATE coordinator_tasks SET state = 'needs_you', line = 'Wants permission: xcodebuild test'
     WHERE id = ?`
  ).run(plan.tasks[0].id);
  const server = await import("../../lib/runs/server");
  const page = await import("../../lib/runs/page");
  const query = {
    state: "all" as const,
    sources: ["plan" as const],
    project: null,
    machine: null,
    session: null,
    limit: 50,
    before: null,
  };
  const list = await server.listRuns(query as never, { all: true });
  assert.equal(list.sources.plan, "ok");
  const run = list.runs.find((r) => r.id === `plan:${plan.id}`)!;
  assert.ok(run, "listed");
  assert.equal(run.source, "plan");
  assert.equal(run.state, "waiting");
  assert.equal(run.where, "0 of 3 tasks done · 1 needs you");
  assert.deepEqual(run.actions.open, { kind: "work", sessionId: "s1" });
  assert.equal(run.actions.cancel, null);
  assert.equal(run.actions.again, null);
  assert.equal(run.startedBy?.sessionId, "s1");

  // A chat's own read: the coordinator sees its plan, another chat doesn't
  const own = await server.listRuns(query as never, { agentSession: "s1" });
  assert.equal(own.runs.length, 1);
  const other = await server.listRuns(query as never, { agentSession: "x9" });
  assert.equal(other.runs.length, 0);

  const detail = await page.runPage(`plan:${plan.id}`);
  assert.ok(detail);
  assert.deepEqual(
    detail!.graph.columns.map((c) => c.steps[0].state),
    ["going", "going", "waiting"]
  );
  assert.equal(detail!.graph.current, `task:${plan.tasks[0].id}`);
  assert.match(
    detail!.steps[`task:${plan.tasks[0].id}`].sentences[0],
    /Only you can answer/
  );
  assert.equal(page.parseRunId("plan:nope"), null);
  assert.equal(await page.runPage("plan:plan_ffffffffffff"), null);

  // Nothing about it changed by reading it
  const after = storeMod.coordStore().get(plan.id)!;
  assert.deepEqual(
    after.tasks.map((t) => t.state),
    ["needs_you", "working", "queued"]
  );

  // Flag off: the source is off and the page is gone
  flags.setFlags({ coordinator: false });
  try {
    const offList = await server.listRuns({ ...query, fresh: true } as never, {
      all: true,
    });
    assert.equal(offList.sources.plan, "off");
    assert.equal(await page.runPage(`plan:${plan.id}`), null);
  } finally {
    flags.setFlags({ coordinator: true });
  }
});

test("Runs: a plan's state and words as a run", async () => {
  const { planRunState, planWhere, planGraph } =
    await import("../../lib/runs/sources/plans");
  const t = (state: string) => ({ state }) as any;
  assert.equal(planRunState({ state: "done", tasks: [] }), "passed");
  assert.equal(planRunState({ state: "stopped", tasks: [] }), "cancelled");
  assert.equal(
    planRunState({ state: "running", tasks: [t("working"), t("queued")] }),
    "running"
  );
  assert.equal(
    planRunState({ state: "running", tasks: [t("queued")] }),
    "queued"
  );
  assert.equal(
    planWhere({
      state: "running",
      paused: true,
      why: "Paused",
      tasks: [t("done"), t("queued")],
    }),
    "1 of 2 tasks done · paused"
  );
  assert.equal(
    planWhere({
      state: "stopped",
      paused: false,
      why: "You stopped it",
      tasks: [],
    }),
    "Stopped: You stopped it"
  );
  const empty = planGraph({
    state: "running",
    paused: false,
    why: null,
    tasks: [],
  });
  assert.equal(empty.columns[0].note, "No tasks");
  assert.equal(empty.current, null);
});
