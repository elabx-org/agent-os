/**
 * Coordinator chats, slice 3: files in Delivered. A worker delivers a file
 * from inside its own working folder only (traversal, absolute paths
 * outside, links out, another worker's folder, AgentOS's own folder, .git,
 * hard links, size and count are refused); it is copied into the plan's
 * store; the owner alone views it (pictures and text) or downloads it with
 * a single-use ticket, as an attachment; Remove, the 14-day sweep and the
 * plan's delete take the copies with them.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "agentos-coord-files-"))
);
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "agentos");
process.env.AGENTOS_DISABLE_PUSH = "1";
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

const HOST = "agent.example.com";
const W1DIR = path.join(tmp, "work", "w1");
const W2DIR = path.join(tmp, "work", "w2");
const SECRET = path.join(tmp, "secret.txt");
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3,
]);

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let list: { POST: Handler };
let one: { GET: Handler; DELETE: Handler };
let deliverRoute: { POST: Handler };
let removeRoute: { DELETE: Handler };
let fileRoute: { POST: Handler; GET: Handler };
let flags: typeof import("../../lib/flags");
let dbm: typeof import("../../lib/db");
let runner: typeof import("../../lib/coordinator/runner");
let storeMod: typeof import("../../lib/coordinator/store");
let files: typeof import("../../lib/coordinator/files");
let loop: typeof import("../../lib/coordinator/loop");
let types: typeof import("../../lib/coordinator/types");
let proof: typeof import("../../lib/user-proof");

before(async () => {
  fs.mkdirSync(path.join(W1DIR, "build"), { recursive: true });
  fs.mkdirSync(path.join(W1DIR, ".git"), { recursive: true });
  fs.mkdirSync(W2DIR, { recursive: true });
  fs.writeFileSync(path.join(W1DIR, "build", "report.txt"), "All 46 passed\n");
  fs.writeFileSync(path.join(W1DIR, "shot.png"), PNG);
  fs.writeFileSync(path.join(W1DIR, "page.svg"), "<svg onload=alert(1)/>");
  fs.writeFileSync(path.join(W1DIR, ".git", "config"), "[core]\n");
  fs.writeFileSync(path.join(W2DIR, "theirs.txt"), "the other worker's\n");
  fs.writeFileSync(SECRET, "secret\n");
  fs.symlinkSync(SECRET, path.join(W1DIR, "out-link.txt"));
  fs.symlinkSync(path.join(W2DIR), path.join(W1DIR, "to-w2"));
  fs.symlinkSync(
    path.join(W1DIR, "build", "report.txt"),
    path.join(W1DIR, "in-link.txt")
  );
  fs.linkSync(SECRET, path.join(W1DIR, "hard.txt"));
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    proof = await import("../../lib/user-proof");
    list = (await import("../../app/api/coordinator/route")) as never;
    one = (await import("../../app/api/coordinator/[id]/route")) as never;
    deliverRoute =
      (await import("../../app/api/coordinator/deliver/route")) as never;
    removeRoute =
      (await import("../../app/api/coordinator/[id]/delivered/[itemId]/route")) as never;
    fileRoute =
      (await import("../../app/api/coordinator/[id]/files/[itemId]/route")) as never;
    runner = await import("../../lib/coordinator/runner");
    storeMod = await import("../../lib/coordinator/store");
    files = await import("../../lib/coordinator/files");
    loop = await import("../../lib/coordinator/loop");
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
            ('w3', 'Worker at the root', 'claude-w3', '/', 'p1', 'claude')`
  ).run(tmp, W1DIR, W2DIR);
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
  };
}

const deliver = async (who: string, filePath: string, title = "Report") =>
  json(
    await deliverRoute.POST(
      req("/api/coordinator/deliver", "POST", agent(who), {
        kind: "file",
        title,
        path: filePath,
      })
    )
  );

const wipe = () => {
  dbm.getDb().exec(
    `DELETE FROM coordinator_delivered; DELETE FROM coordinator_tasks;
       DELETE FROM coordinator_plans;`
  );
  fs.rmSync(files.filesRoot(), { recursive: true, force: true });
};

/** A plan whose first three tasks started as w1, w2 and w3 */
async function planWithWorkers() {
  const made = await json(
    await list.POST(
      req("/api/coordinator", "POST", agent("claude-s1"), {
        title: "Ship it",
        tasks: [
          { title: "One", isolate: false },
          { title: "Two", isolate: false },
          { title: "Three", isolate: false },
        ],
      })
    )
  );
  assert.equal(made.status, 201, JSON.stringify(made.body));
  // Three at once
  storeMod.coordStore().updatePlan(made.body.plan.id, { slots: 3 });
  let n = 0;
  await runner.coordinatorPass({
    store: storeMod.coordStore(),
    now: Date.now,
    coordinator: (id) =>
      id === "s1" ? { name: "Coordinator", tmux: "claude-s1" } : null,
    machine: () => ({ ok: true }),
    look: async () => ({ kind: "working", line: null }),
    start: async () => {
      n++;
      return { sessionId: `w${n}`, name: `Worker ${n}` };
    },
    tell: () => {},
  });
  // Two per look: the third in the next
  await runner.coordinatorPass({
    store: storeMod.coordStore(),
    now: Date.now,
    coordinator: (id) =>
      id === "s1" ? { name: "Coordinator", tmux: "claude-s1" } : null,
    machine: () => ({ ok: true }),
    look: async () => ({ kind: "working", line: null }),
    start: async () => {
      n++;
      return { sessionId: `w${n}`, name: `Worker ${n}` };
    },
    tell: () => {},
  });
  const plan = storeMod.coordStore().get(made.body.plan.id)!;
  assert.deepEqual(
    plan.tasks.map((t) => t.worker?.sessionId),
    ["w1", "w2", "w3"]
  );
  return plan;
}

const storeDir = (planId: string) => path.join(files.filesRoot(), planId);

test("path safety: only a regular file inside the worker's own folder", async () => {
  wipe();
  await planWithWorkers();
  const refused: [string, string, number, string][] = [
    ["w1", "../w2/theirs.txt", 403, "file_outside"],
    ["w1", "build/../../w2/theirs.txt", 403, "file_outside"],
    ["w1", SECRET, 403, "file_outside"],
    ["w1", path.join(W2DIR, "theirs.txt"), 403, "file_outside"],
    // Links that lead out: to a file, and through a folder
    ["w1", "out-link.txt", 403, "file_outside"],
    ["w1", "to-w2/theirs.txt", 403, "file_outside"],
    // A hard link to a file elsewhere
    ["w1", "hard.txt", 403, "file_outside"],
    ["w1", "nope.txt", 404, "file_missing"],
    // A folder isn't a file
    ["w1", "build", 404, "file_missing"],
    // A worker started at / can't hand out anything at all
    ["w3", "etc/hostname", 403, "file_outside"],
    ["w3", SECRET, 403, "file_outside"],
  ];
  for (const [who, p, status, code] of refused) {
    const r = await deliver(`claude-${who}`, p);
    assert.equal(r.status, status, `${who} ${p}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.code, code, p);
  }
  // .git is refused before anything is looked at
  const git = await deliver("claude-w1", ".git/config");
  assert.equal(git.status, 400);
  // The coordinator and the owner deliver nothing
  const coord = await json(
    await deliverRoute.POST(
      req("/api/coordinator/deliver", "POST", agent("claude-s1"), {
        kind: "file",
        title: "x",
        path: "README.md",
      })
    )
  );
  assert.equal(coord.status, 403);
  // Nothing was copied for any of them
  assert.equal(fs.existsSync(files.filesRoot()), false);
  // A link that stays inside is fine: it is the file it leads to
  const inside = await deliver("claude-w1", "in-link.txt", "Linked");
  assert.equal(inside.status, 201, JSON.stringify(inside.body));
});

test("size: over the limit is refused, and nothing is kept", async () => {
  wipe();
  const plan = await planWithWorkers();
  assert.equal(types.FILE_MAX, 25 * 1024 * 1024);
  // One byte over 25 MB (a sparse file: nothing is written)
  const big = path.join(W1DIR, "big.bin");
  fs.writeFileSync(big, "");
  fs.truncateSync(big, types.FILE_MAX + 1);
  try {
    const r = await deliver("claude-w1", "big.bin");
    assert.equal(r.status, 413);
    assert.equal(r.body.code, "file_too_big");
    // Exactly 25 MB is fine
    fs.truncateSync(big, types.FILE_MAX);
    const ok = await deliver("claude-w1", "big.bin", "Big");
    assert.equal(ok.status, 201);
    assert.equal(ok.body.item.size, types.FILE_MAX);
    storeMod.coordStore().removeDelivered(plan.id, ok.body.item.id);
    await files.removeCopies([{ planId: plan.id, keptId: ok.body.item.id }]);
  } finally {
    fs.rmSync(big);
  }
  assert.equal(storeMod.coordStore().delivered(plan.id).length, 0);
  assert.deepEqual(fs.readdirSync(storeDir(plan.id)), []);
});

test("a delivered file is copied (0600), versioned, and shown by its bytes", async () => {
  wipe();
  const plan = await planWithWorkers();
  const a = await deliver("claude-w1", "build/report.txt");
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.item.version, 1);
  assert.equal(a.body.item.size, 14);
  const copy = path.join(storeDir(plan.id), `${a.body.item.id}.bin`);
  assert.equal(fs.readFileSync(copy, "utf8"), "All 46 passed\n");
  assert.equal(fs.statSync(copy).mode & 0o777, 0o600);
  assert.equal(fs.statSync(storeDir(plan.id)).mode & 0o777, 0o700);
  // A copy: the worker changing its file later changes nothing kept
  fs.writeFileSync(path.join(W1DIR, "build", "report.txt"), "changed\n");
  const b = await deliver("claude-w1", "build/report.txt");
  assert.equal(b.body.item.version, 2);
  fs.writeFileSync(path.join(W1DIR, "build", "report.txt"), "All 46 passed\n");
  assert.equal(fs.readFileSync(copy, "utf8"), "All 46 passed\n");
  await deliver("claude-w1", "shot.png", "Screenshot");
  await deliver("claude-w1", "page.svg", "Picture?");

  const read = await json(
    await one.GET(req(`/api/coordinator/${plan.id}`, "GET", owner()), {
      params: Promise.resolve({ id: plan.id }),
    })
  );
  const byTitle = new Map(
    (read.body.delivered as any[]).map((d) => [d.title, d])
  );
  const report = byTitle.get("Report");
  assert.equal(report.kind, "file");
  assert.equal(report.versions, 2);
  assert.deepEqual(report.file, {
    name: "report.txt",
    path: "build/report.txt",
    size: 8,
    show: "text",
    gone: false,
  });
  assert.equal(report.earlier[0].file.size, 14);
  assert.equal(byTitle.get("Screenshot").file.show, "image");
  // An SVG is never a picture: downloaded only
  assert.equal(byTitle.get("Picture?").file.show, "other");
});

test("count: at most 20 files per task, every version counted", async () => {
  wipe();
  const plan = await planWithWorkers();
  for (let i = 0; i < types.FILES_PER_TASK; i++)
    assert.equal(
      (await deliver("claude-w1", "shot.png", `S${i % 3}`)).status,
      201
    );
  const over = await deliver("claude-w1", "shot.png", "Another");
  assert.equal(over.status, 409);
  assert.equal(over.body.code, "too_many_files");
  // Another task has its own count
  fs.writeFileSync(path.join(W2DIR, "mine.txt"), "w2\n");
  assert.equal((await deliver("claude-w2", "mine.txt")).status, 201);
  assert.equal(
    fs.readdirSync(storeDir(plan.id)).filter((f) => f.endsWith(".bin")).length,
    types.FILES_PER_TASK + 1
  );
});

test("view and download: the owner's only; pictures and text shown, the rest an attachment by ticket", async () => {
  wipe();
  const plan = await planWithWorkers();
  const text = (await deliver("claude-w1", "build/report.txt")).body.item.id;
  const png = (await deliver("claude-w1", "shot.png", "Shot")).body.item.id;
  const svg = (await deliver("claude-w1", "page.svg", "Svg")).body.item.id;
  const post = (itemId: string, who: Record<string, string>, as: string) =>
    fileRoute.POST(
      req(`/api/coordinator/${plan.id}/files/${itemId}`, "POST", who, { as }),
      { params: Promise.resolve({ id: plan.id, itemId }) }
    );
  // A chat (the coordinator or a worker) or a stale tab: refused
  for (const who of [
    agent("claude-s1"),
    agent("claude-w1"),
    { ...owner(), cookie: "" },
  ]) {
    assert.equal((await post(png, who, "view")).status, 403);
    assert.equal((await post(png, who, "download")).status, 403);
  }
  const pic = await post(png, owner(), "view");
  assert.equal(pic.status, 200);
  assert.equal(pic.headers.get("content-type"), "image/png");
  assert.equal(pic.headers.get("x-content-type-options"), "nosniff");
  assert.match(pic.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.deepEqual(Buffer.from(await pic.arrayBuffer()), PNG);
  const words = await post(text, owner(), "view");
  assert.equal(words.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await words.text(), "All 46 passed\n");
  assert.equal((await post(svg, owner(), "view")).status, 415);

  // Download: a ticket, then the file as an attachment, once
  const t = await json(await post(svg, owner(), "download"));
  assert.equal(t.status, 200);
  assert.match(
    t.body.url,
    /^\/api\/coordinator\/plan_[0-9a-f]{12}\/files\/dlv_[0-9a-f]{12}\?t=[\w-]{43}&machine=hub$/
  );
  assert.equal(t.body.name, "page.svg");
  const get = (url: string, who: Record<string, string>) => {
    const itemId = url.split("/files/")[1].split("?")[0];
    return fileRoute.GET(req(url, "GET", who), {
      params: Promise.resolve({ id: plan.id, itemId }),
    });
  };
  const nav = { ...owner() } as Record<string, string>;
  delete nav.origin;
  // A chat with the ticket: refused, and the ticket stays unspent
  assert.equal((await get(t.body.url, agent("claude-w1"))).status, 403);
  const file = await get(t.body.url, nav);
  assert.equal(file.status, 200, await file.clone().text());
  assert.equal(file.headers.get("content-type"), "application/octet-stream");
  assert.match(
    file.headers.get("content-disposition") ?? "",
    /^attachment; filename="page.svg"/
  );
  assert.equal(file.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await file.text(), "<svg onload=alert(1)/>");
  // Spent
  assert.equal((await get(t.body.url, nav)).status, 403);
  // A ticket for one file doesn't open another
  const t2 = await json(await post(text, owner(), "download"));
  const swapped = t2.body.url.replace(text, png);
  assert.equal((await get(swapped, nav)).status, 403);
});

test("Remove through the route takes the item's copies; a chat can't", async () => {
  wipe();
  const plan = await planWithWorkers();
  const v1 = (await deliver("claude-w1", "build/report.txt")).body.item.id;
  const v2 = (await deliver("claude-w1", "build/report.txt")).body.item.id;
  const keep = (await deliver("claude-w1", "shot.png", "Shot")).body.item.id;
  const remove = (itemId: string, who: Record<string, string>) =>
    removeRoute.DELETE(
      req(`/api/coordinator/${plan.id}/delivered/${itemId}`, "DELETE", who),
      { params: Promise.resolve({ id: plan.id, itemId }) }
    );
  for (const who of [agent("claude-s1"), agent("claude-w1")])
    assert.equal((await remove(v1, who)).status, 403);
  assert.ok(fs.existsSync(path.join(storeDir(plan.id), `${v1}.bin`)));
  const r = await remove(v1, owner());
  assert.equal(r.status, 200);
  // Every version of it, by any version's id
  assert.equal(fs.existsSync(path.join(storeDir(plan.id), `${v1}.bin`)), false);
  assert.equal(fs.existsSync(path.join(storeDir(plan.id), `${v2}.bin`)), false);
  assert.ok(fs.existsSync(path.join(storeDir(plan.id), `${keep}.bin`)));
  assert.deepEqual(
    storeMod
      .coordStore()
      .delivered(plan.id)
      .map((d) => d.id),
    [keep]
  );
  assert.equal((await remove(v2, owner())).status, 404);
});

test("the 14-day sweep removes the copies (the item says so); a plan's delete removes its store", async () => {
  wipe();
  const plan = await planWithWorkers();
  const old = (await deliver("claude-w1", "build/report.txt")).body.item.id;
  const fresh = (await deliver("claude-w1", "shot.png", "Shot")).body.item.id;
  dbm
    .getDb()
    .prepare(`UPDATE coordinator_delivered SET created_at = ? WHERE id = ?`)
    .run(Date.now() - types.FILE_KEEP_MS - 1000, old);
  // A store left by a plan that's gone
  const orphan = path.join(files.filesRoot(), "plan_0000000000ff");
  fs.mkdirSync(orphan);
  fs.writeFileSync(path.join(orphan, "dlv_0000000000ff.bin"), "x");
  await loop.coordinatorSweep();
  assert.equal(
    fs.existsSync(path.join(storeDir(plan.id), `${old}.bin`)),
    false
  );
  assert.ok(fs.existsSync(path.join(storeDir(plan.id), `${fresh}.bin`)));
  assert.equal(fs.existsSync(orphan), false);
  const read = await json(
    await one.GET(req(`/api/coordinator/${plan.id}`, "GET", owner()), {
      params: Promise.resolve({ id: plan.id }),
    })
  );
  const report = (read.body.delivered as any[]).find(
    (d) => d.title === "Report"
  );
  assert.equal(report.file.gone, true);
  const view = await fileRoute.POST(
    req(`/api/coordinator/${plan.id}/files/${old}`, "POST", owner(), {
      as: "view",
    }),
    { params: Promise.resolve({ id: plan.id, itemId: old }) }
  );
  assert.equal(view.status, 410);

  const del = await one.DELETE(
    req(`/api/coordinator/${plan.id}`, "DELETE", owner()),
    { params: Promise.resolve({ id: plan.id }) }
  );
  assert.equal(del.status, 200);
  assert.equal(fs.existsSync(storeDir(plan.id)), false);
});

test("sniffType: four picture types by their bytes; text by its name and bytes; never SVG", () => {
  const s = files.sniffType;
  assert.equal(s("a.png", PNG), "image/png");
  assert.equal(s("a.txt", PNG), "image/png");
  assert.equal(s("a.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(s("a.gif", Buffer.from("GIF89a...")), "image/gif");
  assert.equal(s("a.webp", Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "image/webp");
  assert.equal(
    s("a.png", Buffer.from("not a png")),
    "application/octet-stream"
  );
  assert.equal(s("a.svg", Buffer.from("<svg/>")), "application/octet-stream");
  assert.equal(s("notes.md", Buffer.from("# Hi\n")), "text/plain");
  assert.equal(
    s("a.txt", Buffer.from([0x61, 0, 0x62])),
    "application/octet-stream"
  );
  assert.equal(
    s("a.txt", Buffer.from([0xc3, 0x28])),
    "application/octet-stream"
  );
  assert.equal(s("binary", Buffer.from("plain")), "application/octet-stream");
});
