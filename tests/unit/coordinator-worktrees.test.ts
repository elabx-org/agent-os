/**
 * Coordinator chats, slice 3: workers in their own worktrees. The rules
 * (branch names, when a task gets one), the worktree made in a real temp
 * git repository from its HEAD, a worker's start told to work there, and a
 * deleted plan's worktrees: removed only when clean with nothing new on the
 * branch, else kept for the owner's Remove (owner-only routes).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "agentos-coord-wt-"))
);
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "agentos");
// lib/worktrees.ts puts worktrees under ~/.agent-os/worktrees: a fake home
process.env.HOME = path.join(tmp, "home");
process.env.AGENTOS_DISABLE_PUSH = "1";
process.env.GIT_AUTHOR_NAME = "Test";
process.env.GIT_AUTHOR_EMAIL = "test@example.com";
process.env.GIT_COMMITTER_NAME = "Test";
process.env.GIT_COMMITTER_EMAIL = "test@example.com";
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

const HOST = "agent.example.com";
const repo = path.join(tmp, "harbor");
const plain = path.join(tmp, "plain");

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let rules: typeof import("../../lib/coordinator/rules");
let storeMod: typeof import("../../lib/coordinator/store");
let wt: typeof import("../../lib/coordinator/worktrees");
let server: typeof import("../../lib/coordinator/server");
let flags: typeof import("../../lib/flags");
let dbm: typeof import("../../lib/db");
let proof: typeof import("../../lib/user-proof");
let one: { DELETE: Handler; GET: Handler };
let keptList: { GET: Handler };
let keptOne: { DELETE: Handler };
let list: { POST: Handler };

before(async () => {
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "README.md"), "hello\n");
  fs.writeFileSync(path.join(repo, ".gitignore"), "node_modules/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "first");
  fs.mkdirSync(plain);
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    proof = await import("../../lib/user-proof");
    rules = await import("../../lib/coordinator/rules");
    storeMod = await import("../../lib/coordinator/store");
    wt = await import("../../lib/coordinator/worktrees");
    server = await import("../../lib/coordinator/server");
    one = (await import("../../app/api/coordinator/[id]/route")) as never;
    list = (await import("../../app/api/coordinator/route")) as never;
    keptList =
      (await import("../../app/api/coordinator/worktrees/route")) as never;
    keptOne =
      (await import("../../app/api/coordinator/worktrees/[wtId]/route")) as never;
  } finally {
    console.log = log;
  }
  const db = dbm.getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', ?),
       ('p2', 'Plain', ?)`
  ).run(repo, plain);
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, agent_type)
     VALUES ('s1', 'Coordinator', 'claude-s1', ?, 'p1', 'claude'),
            ('s2', 'Plain coordinator', 'claude-s2', ?, 'p2', 'claude')`
  ).run(repo, plain);
  flags.setFlags({ coordinator: true });
});

after(() => {
  try {
    flags.setFlags({ coordinator: false });
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

const owner = () => ({
  host: HOST,
  origin: `https://${HOST}`,
  "sec-fetch-site": "same-origin",
  cookie: `${proof.USER_PROOF_COOKIE}=${proof.userSecret()}`,
});
const agent = (tmux = "claude-s1") => ({
  host: "127.0.0.1:3011",
  "x-agentos-origin": "agent",
  "x-agentos-actor": tmux,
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

const wipe = () =>
  dbm.getDb().exec(
    `DELETE FROM coordinator_delivered; DELETE FROM coordinator_tasks;
       DELETE FROM coordinator_plans; DELETE FROM coordinator_worktrees;`
  );

/** A plan made by a coordinator chat, through the route */
async function makePlan(
  tasks: Record<string, unknown>[],
  who = agent()
): Promise<import("../../lib/coordinator/types").Plan> {
  const res = await list.POST(
    req("/api/coordinator", "POST", who, { title: "Ship it", tasks })
  );
  const body = (await res.json()) as { plan: never };
  assert.equal(res.status, 201, JSON.stringify(body));
  return body.plan;
}

const branches = () =>
  git(repo, "branch", "--list", "coord/*", "--format=%(refname:short)")
    .split("\n")
    .filter(Boolean);

// ---- the rules ----

test("branchFor: coord/<plan short id>/<task slug>, -n on a clash", () => {
  const t = { title: "Fix the toolbar height!", position: 0 };
  assert.equal(
    rules.branchFor("plan_3f9a0c1b2d4e", t),
    "coord/3f9a0c/fix-the-toolbar-height"
  );
  assert.equal(
    rules.branchFor("plan_3f9a0c1b2d4e", t, 2),
    "coord/3f9a0c/fix-the-toolbar-height-2"
  );
  // Nothing usable in the title: its place
  assert.equal(
    rules.branchFor("plan_3f9a0c1b2d4e", { title: "!!!", position: 4 }),
    "coord/3f9a0c/task-5"
  );
  const long = rules.taskSlug("a".repeat(39) + " b c d e f", 0);
  assert.ok(long.length <= 40 && !long.endsWith("-"), long);
});

test("canOverlap and wantsWorktree: beside another task, in a git project", () => {
  const t = (id: string, dependsOn: string[] = []) => ({ id, dependsOn });
  // A chain never runs two at once
  const chain = [t("a"), t("b", ["a"]), t("c", ["b"])];
  assert.equal(
    rules.canOverlap({ id: "b" }, { slots: 2, tasks: chain }),
    false
  );
  // Two free tasks do, unless there's one slot
  const free = [t("a"), t("b"), t("c", ["a", "b"])];
  assert.equal(rules.canOverlap({ id: "a" }, { slots: 2, tasks: free }), true);
  assert.equal(rules.canOverlap({ id: "c" }, { slots: 2, tasks: free }), false);
  assert.equal(rules.canOverlap({ id: "a" }, { slots: 1, tasks: free }), false);
  const plan = { slots: 2, tasks: free };
  const task = (extra: object = {}) => ({
    id: "a",
    machine: null,
    isolate: null,
    ...extra,
  });
  assert.equal(rules.wantsWorktree(task(), plan, true), true);
  assert.equal(rules.wantsWorktree(task(), plan, false), false);
  assert.equal(
    rules.wantsWorktree(task({ isolate: false }), plan, true),
    false
  );
  assert.equal(
    rules.wantsWorktree(task({ isolate: true }), plan, false),
    "no_git"
  );
  assert.equal(
    rules.wantsWorktree(task({ isolate: true }), { slots: 1, tasks: [] }, true),
    true
  );
  // Never on a linked machine
  assert.equal(
    rules.wantsWorktree(
      task({ machine: "m_0123456789ab", isolate: true }),
      plan,
      true
    ),
    false
  );
});

test("taskInputOf and taskPatch: isolate is true, false or left out", () => {
  const read = rules.taskInputOf({ title: "x", isolate: true });
  assert.ok(read.ok && read.value.isolate === true);
  const unset = rules.taskInputOf({ title: "x" });
  assert.ok(unset.ok && unset.value.isolate === null);
  assert.equal(rules.taskInputOf({ title: "x", isolate: "yes" }).ok, false);
});

// ---- the worktree itself ----

test("worktreeFor: a new worktree on its branch from the project's HEAD; reused when tried again", async () => {
  wipe();
  const plan = await makePlan([
    { title: "Fix toolbar" },
    { title: "Fix toolbar" },
    { title: "Docs", after: [1, 2] },
  ]);
  const store = storeMod.coordStore();
  const head = git(repo, "rev-parse", "HEAD");
  const [a, b, c] = plan.tasks;
  const got = await wt.worktreeFor(store, plan, a, repo);
  assert.ok(got);
  assert.equal(got.branch, rules.branchFor(plan.id, a));
  assert.ok(fs.existsSync(path.join(got.path, "README.md")));
  assert.ok(got.path.startsWith(path.join(process.env.HOME!, ".agent-os")));
  assert.equal(git(got.path, "rev-parse", "HEAD"), head);
  assert.equal(git(got.path, "rev-parse", "--abbrev-ref", "HEAD"), got.branch);
  // The same title: its own branch, "-2"
  const second = await wt.worktreeFor(store, plan, b, repo);
  assert.equal(second?.branch, `${rules.branchFor(plan.id, b)}-2`);
  assert.notEqual(second?.path, got.path);
  // After both: it never runs beside another, so the project's own folder
  assert.equal(await wt.worktreeFor(store, plan, c, repo), null);
  // Tried again: the same worktree
  assert.equal(got.fresh, true);
  assert.deepEqual(await wt.worktreeFor(store, plan, a, repo), {
    ...got,
    fresh: false,
  });
  // The task shows it
  const read = store.get(plan.id)!;
  assert.deepEqual(read.tasks[0].worktree, {
    branch: got.branch,
    path: got.path,
  });
  assert.equal(read.tasks[2].worktree, null);
});

test("worktreeFor: never when the task says no; refused when it asks in a folder that isn't git", async () => {
  wipe();
  const plan = await makePlan([
    { title: "One", isolate: false },
    { title: "Two" },
  ]);
  const store = storeMod.coordStore();
  assert.equal(await wt.worktreeFor(store, plan, plan.tasks[0], repo), null);
  // Not a git repository: left open, no worktree; asked for, refused
  assert.equal(await wt.worktreeFor(store, plan, plan.tasks[1], plain), null);
  await assert.rejects(
    wt.worktreeFor(store, plan, { ...plan.tasks[1], isolate: true }, plain),
    /git repository/
  );
});

test("a worker's start: in its worktree, told its branch, through POST /api/sessions", async () => {
  wipe();
  const plan = await makePlan([{ title: "Alpha" }, { title: "Beta" }]);
  const seen: { url: string; body: Record<string, unknown> }[] = [];
  const fake = http.createServer((rq, rs) => {
    let text = "";
    rq.on("data", (d) => (text += d));
    rq.on("end", () => {
      seen.push({ url: rq.url ?? "", body: JSON.parse(text) });
      rs.writeHead(201, { "content-type": "application/json" });
      rs.end(JSON.stringify({ session: { id: "w-alpha", name: "Alpha" } }));
    });
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  const before = process.env.PORT;
  process.env.PORT = String((fake.address() as { port: number }).port);
  try {
    const deps = server.liveCoordinatorDeps();
    const lead = deps.coordinator("s1")!;
    const out = await deps.start(plan, plan.tasks[0], "Do alpha", lead);
    assert.equal(out.sessionId, "w-alpha");
  } finally {
    process.env.PORT = before;
    fake.close();
  }
  const sent = seen[0];
  assert.equal(sent.url, "/api/sessions");
  const branch = rules.branchFor(plan.id, plan.tasks[0]);
  const own = storeMod.coordStore().worktreeOfTask(plan.tasks[0].id)!;
  assert.equal(sent.body.workingDirectory, own.path);
  assert.equal(sent.body.useWorktree, false);
  assert.equal(sent.body.autoApprove, false);
  assert.match(String(sent.body.initialPrompt), /^Do alpha\n\n\[You work/);
  assert.ok(String(sent.body.initialPrompt).includes(branch));
});

// ---- a deleted plan's worktrees ----

test("releasePlanWorktrees: clean with nothing new goes; changes, commits or a running worker keep it", async () => {
  wipe();
  const plan = await makePlan([
    { title: "Clean" },
    { title: "Dirty" },
    { title: "Committed" },
    { title: "Merged" },
    { title: "Running" },
    { title: "Ignored only" },
  ]);
  const store = storeMod.coordStore();
  const made = [];
  for (const t of plan.tasks)
    made.push((await wt.worktreeFor(store, plan, t, repo))!);
  const [clean, dirty, committed, merged, running, ignored] = made;
  fs.writeFileSync(path.join(dirty.path, "README.md"), "changed\n");
  fs.writeFileSync(path.join(committed.path, "new.txt"), "x\n");
  git(committed.path, "add", ".");
  git(committed.path, "commit", "-q", "-m", "work");
  fs.writeFileSync(path.join(merged.path, "merged.txt"), "x\n");
  git(merged.path, "add", ".");
  git(merged.path, "commit", "-q", "-m", "merged work");
  git(repo, "merge", "-q", "--ff-only", merged.branch);
  fs.mkdirSync(path.join(ignored.path, "node_modules"));
  fs.writeFileSync(path.join(ignored.path, "node_modules", "x.js"), "x");

  const runningTask = plan.tasks[4].id;
  const report = await wt.releasePlanWorktrees(
    store,
    plan.id,
    async (id) => id === runningTask
  );
  assert.deepEqual(report, { removed: 3, kept: 3 });
  for (const gone of [clean, merged, ignored]) {
    assert.equal(fs.existsSync(gone.path), false, gone.branch);
    assert.ok(!branches().includes(gone.branch), gone.branch);
  }
  for (const kept of [dirty, committed, running]) {
    assert.ok(fs.existsSync(kept.path), kept.branch);
    assert.ok(branches().includes(kept.branch), kept.branch);
  }
  const listed = store.keptWorktrees("s1");
  assert.deepEqual(
    listed.map((w) => [w.branch, w.why]).sort(),
    [
      [committed.branch, "Its branch has commits that aren't merged"],
      [dirty.branch, "It has changes that aren't committed"],
      [running.branch, "Its worker chat is still running"],
    ].sort()
  );
  // The dirty one's change is still there
  assert.equal(
    fs.readFileSync(path.join(dirty.path, "README.md"), "utf8"),
    "changed\n"
  );
});

test("DELETE plan, then the owner's Remove: owner-only routes; the branch with commits stays", async () => {
  wipe();
  const plan = await makePlan([{ title: "Kept one" }, { title: "Gone one" }]);
  const store = storeMod.coordStore();
  const kept = (await wt.worktreeFor(store, plan, plan.tasks[0], repo))!;
  const gone = (await wt.worktreeFor(store, plan, plan.tasks[1], repo))!;
  fs.writeFileSync(path.join(kept.path, "work.txt"), "x\n");
  git(kept.path, "add", ".");
  git(kept.path, "commit", "-q", "-m", "work");
  fs.writeFileSync(path.join(kept.path, "loose.txt"), "not committed\n");

  const ctx = { params: Promise.resolve({ id: plan.id }) };
  // A chat can't delete a plan
  assert.equal(
    (
      await one.DELETE(
        req(`/api/coordinator/${plan.id}`, "DELETE", agent()),
        ctx
      )
    ).status,
    403
  );
  const del = await one.DELETE(
    req(`/api/coordinator/${plan.id}`, "DELETE", owner()),
    { params: Promise.resolve({ id: plan.id }) }
  );
  const delBody = (await del.json()) as { worktrees: unknown };
  assert.equal(del.status, 200);
  assert.deepEqual(delBody.worktrees, { removed: 1, kept: 1 });
  assert.equal(fs.existsSync(gone.path), false);
  assert.ok(fs.existsSync(kept.path));

  // Listed for the owner only
  const asOwner = await keptList.GET(
    req("/api/coordinator/worktrees?sessionId=s1", "GET", owner())
  );
  const listed = (await asOwner.json()) as {
    worktrees: { id: string; branch: string; why: string }[];
  };
  assert.equal(asOwner.status, 200);
  assert.equal(listed.worktrees.length, 1);
  assert.equal(listed.worktrees[0].branch, kept.branch);
  assert.equal(
    (await keptList.GET(req("/api/coordinator/worktrees", "GET", agent())))
      .status,
    403
  );

  const id = listed.worktrees[0].id;
  const wctx = () => ({ params: Promise.resolve({ wtId: id }) });
  for (const who of [agent(), agent("claude-w1"), { ...owner(), cookie: "" }]) {
    const r = await keptOne.DELETE(
      req(`/api/coordinator/worktrees/${id}`, "DELETE", who),
      wctx()
    );
    assert.equal(r.status, 403);
  }
  assert.ok(fs.existsSync(kept.path));
  const removed = await keptOne.DELETE(
    req(`/api/coordinator/worktrees/${id}`, "DELETE", owner()),
    wctx()
  );
  assert.equal(removed.status, 200);
  assert.deepEqual(await removed.json(), { ok: true, branchKept: true });
  assert.equal(fs.existsSync(kept.path), false);
  // Its commits stay on the branch
  assert.ok(branches().includes(kept.branch));
  assert.equal(git(repo, "log", "-1", "--format=%s", kept.branch), "work");
  // Gone now: 404
  const again = await keptOne.DELETE(
    req(`/api/coordinator/worktrees/${id}`, "DELETE", owner()),
    wctx()
  );
  assert.equal(again.status, 404);
});

test("an active worktree (its plan still there) can't be removed through Remove", async () => {
  wipe();
  const plan = await makePlan([{ title: "Live" }, { title: "Other" }]);
  const store = storeMod.coordStore();
  const live = (await wt.worktreeFor(store, plan, plan.tasks[0], repo))!;
  const row = store.worktreeOfTask(plan.tasks[0].id)!;
  const r = await keptOne.DELETE(
    req(`/api/coordinator/worktrees/${row.id}`, "DELETE", owner()),
    { params: Promise.resolve({ wtId: row.id }) }
  );
  assert.equal(r.status, 404);
  assert.ok(fs.existsSync(live.path));
});
