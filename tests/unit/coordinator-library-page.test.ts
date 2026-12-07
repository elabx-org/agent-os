/**
 * Coordinator chats, the Library page: GET /api/coordinator/library lists
 * every file the plans' workers delivered, across plans, newest first,
 * with its plan, worker, size and kind, and the files runs their worker
 * chats started kept (Labs' Runs on). Owner's page only; flag off a 404.
 * A copy counts as there only when it is a regular file inside the plan's
 * own store folder: a link in its place, a plan folder linked out of the
 * store, or an id with "..", is never followed. And the page's search,
 * filters, sort and count line, and the place behind its flag.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "agentos-coord-libpage-"))
);
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "agentos");
process.env.AGENTOS_DISABLE_PUSH = "1";
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

const HOST = "agent.example.com";
const MAC = "m_0123456789ab";
const W1DIR = path.join(tmp, "work", "w1");
const W2DIR = path.join(tmp, "work", "w2");
const W3DIR = path.join(tmp, "work", "w3");
const OUTSIDE = path.join(tmp, "outside");
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3,
]);

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let list: { POST: Handler };
let deliverRoute: { POST: Handler };
let libraryRoute: { GET: Handler };
let flags: typeof import("../../lib/flags");
let dbm: typeof import("../../lib/db");
let runner: typeof import("../../lib/coordinator/runner");
let storeMod: typeof import("../../lib/coordinator/store");
let files: typeof import("../../lib/coordinator/files");
let lib: typeof import("../../lib/coordinator/library");
let proof: typeof import("../../lib/user-proof");
let jobs: typeof import("../../lib/jobs/store");
let places: typeof import("../../lib/places");

before(async () => {
  for (const d of [W1DIR, W2DIR, W3DIR, OUTSIDE])
    fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(W1DIR, "docs"), { recursive: true });
  fs.writeFileSync(path.join(W1DIR, "docs", "notes.md"), "# Notes\n");
  fs.writeFileSync(path.join(W1DIR, "shot.png"), PNG);
  fs.writeFileSync(path.join(W2DIR, "fix.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(W2DIR, "table.csv"), "a,b\n1,2\n");
  fs.writeFileSync(path.join(W3DIR, "blob.bin"), Buffer.from([0, 1, 2, 3]));
  fs.writeFileSync(path.join(OUTSIDE, "secret.txt"), "secret\n");
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    proof = await import("../../lib/user-proof");
    list = (await import("../../app/api/coordinator/route")) as never;
    deliverRoute =
      (await import("../../app/api/coordinator/deliver/route")) as never;
    libraryRoute =
      (await import("../../app/api/coordinator/library/route")) as never;
    runner = await import("../../lib/coordinator/runner");
    storeMod = await import("../../lib/coordinator/store");
    files = await import("../../lib/coordinator/files");
    lib = await import("../../lib/coordinator/library");
    jobs = await import("../../lib/jobs/store");
    places = await import("../../lib/places");
  } finally {
    console.log = log;
  }
  const db = dbm.getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', ?)`
  ).run(tmp);
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, agent_type)
     VALUES ('s1', 'Coordinator one', 'claude-s1', ?, 'p1', 'claude'),
            ('s2', 'Coordinator two', 'claude-s2', ?, 'p1', 'claude'),
            ('w1', 'Worker one', 'claude-w1', ?, 'p1', 'claude'),
            ('w2', 'Worker two', 'claude-w2', ?, 'p1', 'claude'),
            ('w3', 'Worker three', 'claude-w3', ?, 'p1', 'claude')`
  ).run(tmp, tmp, W1DIR, W2DIR, W3DIR);
  db.prepare(
    `INSERT INTO machines (id, name, public_key, status, created_at, agents)
     VALUES (?, 'Mac Studio', 'key', 'approved', 1, 1)`
  ).run(MAC);
  flags.setFlags({ coordinator: true, runs: false });
});

after(() => {
  try {
    flags.setFlags({ coordinator: false, runs: false });
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

const owner = () => ({
  host: HOST,
  origin: `https://${HOST}`,
  "sec-fetch-site": "same-origin",
  cookie: `${proof.USER_PROOF_COOKIE}=${proof.userSecret()}`,
});
const agent = (tmux: string) => ({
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

async function json(res: Response) {
  return {
    status: res.status,
    body: (await res.json()) as Record<string, any>,
    text: "",
  };
}

const readLibrary = async (h: Record<string, string> = owner()) => {
  const res = await libraryRoute.GET(req("/api/coordinator/library", "GET", h));
  const text = await res.text();
  return {
    status: res.status,
    text,
    body: JSON.parse(text) as Record<string, any>,
  };
};

const deliver = async (who: string, filePath: string, title: string) =>
  json(
    await deliverRoute.POST(
      req("/api/coordinator/deliver", "POST", agent(who), {
        kind: "file",
        title,
        path: filePath,
      })
    )
  );

/** A plan by `coord`, its tasks started as the given workers, in order */
async function planBy(
  coord: { id: string; tmux: string },
  title: string,
  workers: string[]
) {
  const made = await json(
    await list.POST(
      req("/api/coordinator", "POST", agent(coord.tmux), {
        title,
        tasks: workers.map((w, i) => ({ title: `Task ${i + 1} for ${w}` })),
      })
    )
  );
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const queue = [...workers];
  storeMod.coordStore().updatePlan(made.body.plan.id, { slots: 4 });
  await runner.coordinatorPass({
    store: storeMod.coordStore(),
    now: Date.now,
    coordinator: (id) =>
      id === coord.id ? { name: coord.id, tmux: coord.tmux } : null,
    machine: () => ({ ok: true }),
    look: async () => ({ kind: "working", line: null }),
    start: async () => {
      const w = queue.shift()!;
      return { sessionId: w, name: `Worker ${w}` };
    },
    tell: () => {},
  });
  return storeMod.coordStore().get(made.body.plan.id)!;
}

let planA: Awaited<ReturnType<typeof planBy>>;
let planB: Awaited<ReturnType<typeof planBy>>;

async function seed() {
  dbm
    .getDb()
    .exec(
      `DELETE FROM coordinator_delivered; DELETE FROM coordinator_tasks; DELETE FROM coordinator_plans; DELETE FROM machine_jobs;`
    );
  planA = await planBy({ id: "s1", tmux: "claude-s1" }, "Ship the fix", [
    "w1",
    "w3",
  ]);
  planB = await planBy({ id: "s2", tmux: "claude-s2" }, "Write the docs", [
    "w2",
  ]);
  const order: [string, string, string][] = [
    ["claude-w1", "docs/notes.md", "Notes"],
    ["claude-w2", "fix.ts", "The fix"],
    ["claude-w1", "shot.png", "Screenshot"],
    ["claude-w2", "table.csv", "Numbers"],
    ["claude-w3", "blob.bin", "Blob"],
  ];
  for (const [i, [who, p, t]] of order.entries()) {
    const r = await deliver(who, p, t);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    // Distinct times, in this order
    dbm
      .getDb()
      .prepare(`UPDATE coordinator_delivered SET created_at = ? WHERE id = ?`)
      .run(1_000_000 + i * 1000, r.body.item.id);
  }
}

test("flag off: the Library route is a 404 for everyone", async () => {
  flags.setFlags({ coordinator: false });
  try {
    assert.equal((await readLibrary()).status, 404);
    assert.equal((await readLibrary(agent("claude-s1"))).status, 404);
  } finally {
    flags.setFlags({ coordinator: true });
  }
});

test("the owner's page only: a chat, no proof, another site, a machine or the link are refused", async () => {
  await seed();
  const chat = await readLibrary(agent("claude-s1"));
  assert.equal(chat.status, 403);
  assert.equal(chat.body.code, "owner_only");
  assert.ok(!chat.text.includes("notes.md"));
  const { cookie: _c, ...noProof } = owner();
  assert.equal((await readLibrary(noProof)).status, 403);
  assert.equal(
    (await readLibrary({ ...owner(), "sec-fetch-site": "cross-site" })).status,
    403
  );
  assert.equal(
    (await readLibrary({ ...owner(), "x-agentos-from-machine": MAC })).status,
    403
  );
  assert.equal(
    (await readLibrary({ ...owner(), "x-agentos-link-proof": "x" })).status,
    403
  );
});

test("lists every delivered file across plans, newest first, with plan, worker, size and kind", async () => {
  await seed();
  const r = await readLibrary();
  assert.equal(r.status, 200, r.text);
  const items = r.body
    .items as import("../../lib/coordinator/library").LibraryItem[];
  assert.deepEqual(
    items.map((i) => i.name),
    ["blob.bin", "table.csv", "shot.png", "fix.ts", "notes.md"]
  );
  assert.deepEqual(
    items.map((i) => i.kind),
    ["other", "data", "picture", "code", "document"]
  );
  const shot = items.find((i) => i.name === "shot.png")!;
  assert.equal(shot.planId, planA.id);
  assert.equal(shot.planTitle, "Ship the fix");
  assert.equal(shot.workerSessionId, "w1");
  assert.equal(shot.workerName, "Worker w1");
  assert.equal(shot.taskTitle, "Task 1 for w1");
  assert.equal(shot.size, PNG.length);
  assert.equal(shot.show, "image");
  assert.equal(shot.gone, false);
  assert.equal(shot.source, "delivered");
  assert.match(shot.itemId!, /^dlv_[0-9a-f]{12}$/);
  const fix = items.find((i) => i.name === "fix.ts")!;
  assert.equal(fix.planId, planB.id);
  assert.equal(fix.planTitle, "Write the docs");
  const notes = items.find((i) => i.name === "notes.md")!;
  assert.equal(notes.path, "docs/notes.md");
  // Both plans, newest first, each with its coordinator chat for Open board
  assert.deepEqual(
    (r.body.plans as { id: string; sessionId: string }[])
      .map((p) => [p.id, p.sessionId])
      .sort(),
    [
      [planA.id, "s1"],
      [planB.id, "s2"],
    ].sort()
  );
  assert.equal(r.body.runs, false);
  // Never a path on this server
  assert.ok(!r.text.includes(tmp), "no absolute path in the list");
  assert.equal(lib.libraryCountLine(items), "5 files from 2 plans");
});

test("a newer version of an item is one row, with its count", async () => {
  await seed();
  fs.writeFileSync(path.join(W1DIR, "docs", "notes.md"), "# Notes v2\n");
  const v2 = await deliver("claude-w1", "docs/notes.md", "notes");
  assert.equal(v2.status, 201);
  assert.equal(v2.body.item.version, 2);
  const items = (await readLibrary()).body.items as {
    name: string;
    versions: number;
    itemId: string;
  }[];
  const notes = items.filter((i) => i.name === "notes.md");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].versions, 2);
  assert.equal(notes[0].itemId, v2.body.item.id);
  assert.equal(items[0].name, "notes.md", "the newest version moves it up");
});

test("path safety: a link in a copy's place, a plan folder linked out, and '..' ids are never followed", async () => {
  await seed();
  const store = storeMod.coordStore();
  const rows = store.delivered(planA.id);
  const shot = rows.find((r) => r.ref === "shot.png")!;
  const notes = rows.find((r) => r.ref === "docs/notes.md")!;
  const dir = path.join(files.filesRoot(), planA.id);
  assert.equal(await files.copyPresent(planA.id, shot.keptId!), true);

  // A link put in a copy's place: not there, and never read
  const copy = path.join(dir, `${shot.keptId}.bin`);
  fs.rmSync(copy);
  fs.symlinkSync(path.join(OUTSIDE, "secret.txt"), copy);
  assert.equal(await files.copyPresent(planA.id, shot.keptId!), false);
  assert.equal(await files.readCopy(planA.id, shot.keptId!), null);
  let items = (await readLibrary()).body.items as {
    name: string;
    gone: boolean;
    planId: string;
  }[];
  assert.equal(items.find((i) => i.name === "shot.png")!.gone, true);
  assert.equal(items.find((i) => i.name === "notes.md")!.gone, false);

  // Names that aren't an item's or a plan's id
  for (const bad of ["../x", "..", `${shot.keptId}/../x`, "dlv_../../etc"])
    assert.equal(await files.copyPresent(planA.id, bad), false, bad);
  for (const bad of ["..", "../plan_0123456789ab", "plan_../..", ""])
    assert.equal(await files.copyPresent(bad, notes.keptId!), false, bad);

  // The plan's folder swapped for a link out of the store
  const moved = path.join(OUTSIDE, "plan-copy");
  fs.renameSync(dir, moved);
  fs.symlinkSync(moved, dir);
  assert.ok(fs.existsSync(path.join(moved, `${notes.keptId}.bin`)));
  assert.equal(await files.copyPresent(planA.id, notes.keptId!), false);
  items = (await readLibrary()).body.items as {
    name: string;
    gone: boolean;
    planId: string;
  }[];
  for (const i of items.filter((x) => x.planId === planA.id))
    assert.equal(i.gone, true, i.name);
  for (const i of items.filter((x) => x.planId === planB.id))
    assert.equal(i.gone, false, i.name);
  fs.unlinkSync(dir);
  fs.renameSync(moved, dir);
});

test("a worker's '..' or absolute path out of its folder is refused, so never in the Library", async () => {
  await seed();
  for (const p of [
    "../../outside/secret.txt",
    path.join(OUTSIDE, "secret.txt"),
  ]) {
    const r = await deliver("claude-w1", p, "Secret");
    assert.equal(r.status, 403, JSON.stringify(r.body));
  }
  fs.symlinkSync(
    path.join(OUTSIDE, "secret.txt"),
    path.join(W1DIR, "link-out.txt")
  );
  try {
    assert.equal(
      (await deliver("claude-w1", "link-out.txt", "Out")).status,
      403
    );
  } finally {
    fs.unlinkSync(path.join(W1DIR, "link-out.txt"));
  }
  const r = await readLibrary();
  assert.ok(!r.text.includes("secret"));
  assert.equal(r.body.items.length, 5);
});

test("a swept copy shows as gone; a removed plan leaves the Library", async () => {
  await seed();
  const store = storeMod.coordStore();
  const refs = store.expireFiles(Date.now() + 60 * 24 * 60 * 60 * 1000);
  await files.removeCopies(refs);
  let r = await readLibrary();
  assert.ok((r.body.items as { gone: boolean }[]).every((i) => i.gone));
  store.remove(planB.id);
  await files.removePlanFiles(planB.id);
  r = await readLibrary();
  assert.ok(
    (r.body.items as { planId: string }[]).every((i) => i.planId === planA.id)
  );
  assert.deepEqual(
    (r.body.plans as { id: string }[]).map((p) => p.id),
    [planA.id]
  );
});

test("run outputs: files kept by runs a plan's worker started, only with Runs on", async () => {
  await seed();
  const kept = (items: unknown[]) =>
    JSON.stringify({ state: "done", items, expiresAt: Date.now() + 60_000 });
  const run = (
    id: string,
    session: string | null,
    via: string,
    items: unknown[]
  ) => {
    jobs.insertJob({
      id,
      role: "sent",
      kind: "command",
      machine_id: "hub",
      origin_session: session,
      origin_name: session,
      title: `Run ${id}`,
      task: "",
      command: "make",
      state: "done",
      via: via as never,
      keep: JSON.stringify(["out"]),
    });
    dbm
      .getDb()
      .prepare(`UPDATE machine_jobs SET kept = ?, ended_at = ? WHERE id = ?`)
      .run(kept(items), 2_000_000, id);
  };
  const file = (n: number, p: string, size = 10) => ({
    n,
    path: p,
    kind: "file",
    size,
    sha256: "a".repeat(64),
  });
  // w1's run (plan A), an unrelated chat's, and one the owner started
  run("cmd_aaaaaaaaaaa1", "w1", "chat", [
    file(0, "out/screen.png", 2048),
    file(1, "out/log.txt"),
    { n: 2, path: "out/dir", kind: "folder", size: 1, sha256: "b".repeat(64) },
  ]);
  run("cmd_aaaaaaaaaaa2", "x9", "chat", [file(0, "out/theirs.png")]);
  run("cmd_aaaaaaaaaaa3", "w1", "user", [file(0, "out/owner.png")]);

  let r = await readLibrary();
  assert.equal(r.body.runs, false);
  assert.ok(
    (r.body.items as { source: string }[]).every((i) => i.source !== "run"),
    "nothing from runs while Runs is off"
  );

  flags.setFlags({ runs: true });
  try {
    r = await readLibrary();
    assert.equal(r.body.runs, true);
    const outs = (
      r.body.items as import("../../lib/coordinator/library").LibraryItem[]
    ).filter((i) => i.source === "run");
    assert.deepEqual(outs.map((o) => o.path).sort(), [
      "out/log.txt",
      "out/screen.png",
    ]);
    const shot = outs.find((o) => o.path === "out/screen.png")!;
    assert.equal(shot.kind, "run");
    assert.equal(shot.show, "image");
    assert.equal(shot.runId, "cmd_aaaaaaaaaaa1");
    assert.equal(shot.n, 0);
    assert.equal(shot.planId, planA.id);
    assert.equal(shot.workerSessionId, "w1");
    assert.equal(shot.runTitle, "Run cmd_aaaaaaaaaaa1");
    assert.equal(shot.gone, false);
    assert.equal(outs.find((o) => o.path === "out/log.txt")!.show, "other");
    // Newest first: the runs ended after every delivery
    assert.equal((r.body.items as { source: string }[])[0].source, "run");

    // An expired keep is gone
    dbm
      .getDb()
      .prepare(`UPDATE machine_jobs SET kept = ? WHERE id = ?`)
      .run(
        JSON.stringify({
          state: "done",
          items: [file(0, "out/screen.png")],
          expiresAt: 1,
        }),
        "cmd_aaaaaaaaaaa1"
      );
    r = await readLibrary();
    const again = (r.body.items as { source: string; gone: boolean }[]).filter(
      (i) => i.source === "run"
    );
    assert.equal(again.length, 1);
    assert.equal(again[0].gone, true);
  } finally {
    flags.setFlags({ runs: false });
  }
});

// ---- the page's search, filters, sort and count ----

const item = (
  over: Partial<import("../../lib/coordinator/library").LibraryItem>
): import("../../lib/coordinator/library").LibraryItem => ({
  key: `dlv:plan_a:${over.name}`,
  source: "delivered",
  name: "x",
  path: "x",
  kind: "other",
  show: "other",
  size: 1,
  gone: false,
  at: 0,
  planId: "plan_a",
  planTitle: "A",
  taskId: "task_a",
  taskTitle: "T",
  workerSessionId: "w1",
  workerName: "W",
  here: true,
  itemId: null,
  versions: 1,
  runId: null,
  runTitle: null,
  n: null,
  ...over,
});

test("kindOf: document, picture, code, data, other", () => {
  assert.equal(lib.kindOf("Report.MD", "text"), "document");
  assert.equal(lib.kindOf("spec.pdf", "other"), "document");
  assert.equal(lib.kindOf("noext", "image"), "picture");
  assert.equal(lib.kindOf("icon.svg", "other"), "picture");
  assert.equal(lib.kindOf("main.tsx", "text"), "code");
  assert.equal(lib.kindOf("a/b/c.py", "text"), "code");
  assert.equal(lib.kindOf("data.JSON", "text"), "data");
  assert.equal(lib.kindOf("rows.csv", "text"), "data");
  assert.equal(lib.kindOf("archive.zip", "other"), "other");
  assert.equal(lib.kindOf(".env", "other"), "other");
  assert.equal(lib.extOf("dir.v2/file"), "");
});

test("filterLibrary: search by name, filter by plan and kind, sort by date or name", () => {
  const all = [
    item({ name: "beta.md", kind: "document", at: 30, planId: "plan_a" }),
    item({ name: "Alpha.png", kind: "picture", at: 10, planId: "plan_b" }),
    item({ name: "gamma.ts", kind: "code", at: 20, planId: "plan_a" }),
    item({ name: "file10.csv", kind: "data", at: 5, planId: "plan_b" }),
    item({ name: "file9.csv", kind: "data", at: 6, planId: "plan_b" }),
    item({
      name: "screen.png",
      kind: "run",
      at: 40,
      planId: "plan_a",
      source: "run",
      key: "run:cmd_1:0",
    }),
  ];
  const names = (q: Parameters<typeof lib.filterLibrary>[1]) =>
    lib.filterLibrary(all, q).map((i) => i.name);
  assert.deepEqual(names({}), [
    "screen.png",
    "beta.md",
    "gamma.ts",
    "Alpha.png",
    "file9.csv",
    "file10.csv",
  ]);
  assert.deepEqual(names({ q: "  ALPHA " }), ["Alpha.png"]);
  assert.deepEqual(names({ q: ".png" }), ["screen.png", "Alpha.png"]);
  assert.deepEqual(names({ plan: "plan_a" }), [
    "screen.png",
    "beta.md",
    "gamma.ts",
  ]);
  assert.deepEqual(names({ plan: "all", kind: "data" }), [
    "file9.csv",
    "file10.csv",
  ]);
  assert.deepEqual(names({ kind: "run" }), ["screen.png"]);
  assert.deepEqual(names({ plan: "plan_b", kind: "picture", q: "al" }), [
    "Alpha.png",
  ]);
  assert.deepEqual(names({ plan: "plan_c" }), []);
  assert.deepEqual(names({ sort: "name" }), [
    "Alpha.png",
    "beta.md",
    "file9.csv",
    "file10.csv",
    "gamma.ts",
    "screen.png",
  ]);
  // The list given isn't changed
  assert.equal(all[0].name, "beta.md");
});

test("libraryCountLine: files and plans, one and many", () => {
  assert.equal(lib.libraryCountLine([]), "0 files from 0 plans");
  assert.equal(
    lib.libraryCountLine([item({ name: "a" })]),
    "1 file from 1 plan"
  );
  assert.equal(
    lib.libraryCountLine([
      item({ name: "a" }),
      item({ name: "b" }),
      item({ name: "c", planId: "plan_b" }),
    ]),
    "3 files from 2 plans"
  );
});

test("the Library place shows only with Coordinator chats on, beside Mocks", () => {
  const off = { runs: false, running: false, runners: false };
  for (const where of ["sidebar", "more", "palette"] as const) {
    assert.ok(
      !places.placesFor(off, where).some((p) => p.id === "library"),
      where
    );
    const on = places.placesFor({ ...off, library: true }, where);
    const ids = on.map((p) => p.id);
    assert.ok(ids.includes("library"), where);
    assert.equal(ids[ids.indexOf("mocks") + 1], "library", where);
  }
  const more = (library: boolean, surface: "session" | "library") =>
    places
      .morePlaces({ surface: surface as never, running: false, library })
      .map((p) => p.id);
  assert.ok(more(true, "session").includes("library"));
  assert.ok(!more(false, "session").includes("library"));
  assert.ok(!more(true, "library").includes("library"));
  assert.equal(places.placeById("library").page, "library");
  assert.equal(places.placeById("library").label, "Library");
});
