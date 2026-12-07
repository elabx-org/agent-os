import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-pulls-routes-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
delete process.env.AGENTOS_DISABLE_TICKERS;
delete process.env.AGENTOS_MACHINE_MODE;
// Sign-in on (a made-up provider; nothing is fetched): approve and merge
// need it. tests/unit/pulls-signin.test.ts has the server without it
process.env.OIDC_ISSUER = "https://auth.invalid";
process.env.OIDC_CLIENT_ID = "agent-os";
process.env.OIDC_CLIENT_SECRET = "test";
process.env.AGENT_OS_PUBLIC_URL = "https://agent.example.com";
const AUTH_SECRET = "s".repeat(40);
process.env.AUTH_SECRET = AUTH_SECRET;

/** The owner's sign-in cookie, as lib/auth.ts signs it */
function signedIn(): string {
  const body = Buffer.from(
    JSON.stringify({
      sub: "owner",
      name: "Owner",
      exp: Math.floor(Date.now() / 1000) + 86400,
    })
  ).toString("base64url");
  const mac = createHmac("sha256", AUTH_SECRET)
    .update(body)
    .digest("base64url");
  return `agentos_session=${body}.${mac}`;
}
const FIXTURES = path.join(__dirname, "../fixtures/pulls");
process.env.AGENTOS_FAKE_GH_DIR = path.join(FIXTURES, "gh");

const HOST = "agent.example.com";
const SLUG = "acme-labs/harbor";
const HEAD_212 = ("a11ce0d4" as string).repeat(6).slice(0, 40);

async function owner(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: HOST,
    origin: `https://${HOST}`,
    "sec-fetch-site": "same-origin",
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}; ${signedIn()}`,
  };
}
const agent = async () => ({ ...(await owner()), "x-agentos-origin": "agent" });
const machine = async () => ({
  ...(await owner()),
  "x-agentos-from-machine": "m_0123456789ab",
});
const crossSite = async () => ({
  ...(await owner()),
  "sec-fetch-site": "cross-site",
});
const script = async () => ({ host: "127.0.0.1:3011" });

const get = (url: string, headers: Record<string, string>) =>
  new Request(`https://${HOST}${url}`, { method: "GET", headers });

let flags: typeof import("../../lib/flags");
let gh: typeof import("../../lib/pulls/gh");
let cache: typeof import("../../lib/pulls/cache");
let dbm: typeof import("../../lib/db");
let store: typeof import("../../lib/jobs/store");
const routes: Record<string, { GET: (r: Request) => Promise<Response> }> = {};

const ROUTES = [
  "/api/pulls",
  "/api/pulls/count",
  `/api/pulls/view?repo=${SLUG}&number=212`,
  `/api/pulls/threads?repo=${SLUG}&number=212`,
  `/api/pulls/diff?repo=${SLUG}&number=212`,
  `/api/pulls/check?repo=${SLUG}&number=212&name=build`,
];

function routeFor(url: string) {
  const p = new URL(url, "https://x").pathname;
  return routes[p];
}

async function call(url: string, headers: Record<string, string>) {
  const res = await routeFor(url).GET(get(url, headers));
  return { status: res.status, body: await res.json(), res };
}

function useFixtures(dir: string) {
  process.env.AGENTOS_FAKE_GH_DIR = path.join(FIXTURES, dir);
  cache.resetPulls();
}

const project = path.join(tmp, "harbor");
const other = path.join(tmp, "plain");

before(async () => {
  // A project whose origin is the made-up repository, and one with no GitHub
  for (const dir of [project, other]) {
    fs.mkdirSync(dir);
    execFileSync("git", ["init", "-q", dir]);
  }
  execFileSync("git", [
    "-C",
    project,
    "remote",
    "add",
    "origin",
    "https://x-access-token:ghp_SECRET@github.com/acme-labs/harbor.git",
  ]);
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    gh = await import("../../lib/pulls/gh");
    cache = await import("../../lib/pulls/cache");
    store = await import("../../lib/jobs/store");
    routes["/api/pulls"] = await import("../../app/api/pulls/route");
    routes["/api/pulls/count"] =
      await import("../../app/api/pulls/count/route");
    routes["/api/pulls/view"] = await import("../../app/api/pulls/view/route");
    routes["/api/pulls/threads"] =
      await import("../../app/api/pulls/threads/route");
    routes["/api/pulls/diff"] = await import("../../app/api/pulls/diff/route");
    routes["/api/pulls/check"] =
      await import("../../app/api/pulls/check/route");
  } finally {
    console.log = log;
  }
  const db = dbm.getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', ?), ('p2', 'Plain', ?)`
  ).run(project, other);
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, branch_name, agent_type)
     VALUES ('s1', 'Toolbar fix', 'nonexistent-s1', ?, 'p1', 'duo/closed-layout', 'claude'),
            ('s2', 'Old settled', 'nonexistent-s2', ?, 'p1', 'notes/fix-markup', 'claude')`
  ).run(project, project);
  db.prepare(`UPDATE sessions SET settled_at = 1 WHERE id = 's2'`).run();
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, branch_name, agent_type)
     VALUES ('s3', 'Settings', 'nonexistent-s3', ?, 'p1', 'settings/new-layout', 'claude')`
  ).run(project);
  store.insertJob({
    id: "job_0123456789ab",
    role: "sent",
    kind: "agent",
    machine_id: "m_0123456789ab",
    origin_session: "s3",
    origin_name: "Settings",
    project_id: "p1",
    title: "Check the layout",
    task: "Check the layout",
    state: "done",
    code: JSON.stringify({ head: "f".repeat(40), unsaved: 0, skipped: 0 }),
  });
  store.insertJob({
    id: "cmd_0123456789ab",
    role: "sent",
    kind: "command",
    machine_id: "hub",
    origin_session: "s1",
    origin_name: "Toolbar fix",
    project_id: "p1",
    title: "npm test",
    task: "",
    command: "npm test",
    state: "failed",
    code: JSON.stringify({ head: HEAD_212, unsaved: 2, skipped: 0 }),
  });
  console.log = () => {};
  console.error = () => {};
});

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  useFixtures("gh");
  flags.setFlags({ pullRequests: true, runs: true });
});

describe("refused before any work", () => {
  test("flag off: 404 on every route, no gh call", async () => {
    flags.setFlags({ pullRequests: false });
    const before = gh.ghCallCount();
    for (const url of ROUTES) {
      const r = await call(url, await owner());
      assert.equal(r.status, 404, url);
      assert.equal(r.body.error, "not_found");
    }
    assert.equal(gh.ghCallCount(), before);
  });
  test("flag off clears what was cached", async () => {
    await call("/api/pulls", await owner());
    assert.equal(
      (await call("/api/pulls/count", await owner())).body.known,
      true
    );
    flags.setFlags({ pullRequests: false });
    await call("/api/pulls/count", await owner());
    flags.setFlags({ pullRequests: true });
    assert.equal(
      (await call("/api/pulls/count", await owner())).body.known,
      false
    );
  });
  for (const [who, headers, reason] of [
    ["a coding agent", agent, undefined],
    ["a linked machine", machine, undefined],
    ["another site", crossSite, "no_proof"],
    ["a script with no proof", script, "no_proof"],
  ] as const) {
    test(`${who}: 403 on every route, no gh call`, async () => {
      const before = gh.ghCallCount();
      for (const url of [...ROUTES, "/api/pulls?fresh=1"]) {
        const r = await call(url, await headers());
        assert.equal(r.status, 403, url);
        assert.equal(r.body.error, "user_only");
        assert.equal(r.body.reason, reason);
        assert.equal(r.res.headers.get("cache-control"), "no-store");
      }
      assert.equal(gh.ghCallCount(), before);
    });
  }
});

describe("the owner's page", () => {
  test("count before any list: not known, and GitHub isn't asked", async () => {
    const before = gh.ghCallCount();
    const r = await call("/api/pulls/count", await owner());
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, {
      known: false,
      needYou: 0,
      review: 0,
      failing: 0,
      at: null,
    });
    assert.equal(gh.ghCallCount(), before);
  });

  test("the list, matched to the chat and counted", async () => {
    const r = await call("/api/pulls", await owner());
    assert.equal(r.status, 200);
    assert.equal(r.res.headers.get("cache-control"), "no-store");
    const b = r.body as import("../../lib/pulls/types").PullsResponse;
    assert.equal(b.state, "ok");
    assert.equal(b.viewer, "harbor-owner");
    assert.deepEqual(b.repos, [
      {
        slug: SLUG,
        label: "Harbor",
        projects: [{ id: "p1", name: "Harbor" }],
        state: "ok",
        count: 10,
      },
    ]);
    assert.equal(b.notes.noGithub, 1);
    assert.ok(
      !JSON.stringify(b).includes("SECRET"),
      "no token from the remote"
    );
    const byN = new Map(b.pulls.map((p) => [p.number, p]));
    assert.equal(byN.get(212)?.chat?.sessionId, "s1");
    assert.equal(byN.get(212)?.chat?.machine.id, "hub");
    assert.equal(byN.get(212)?.mineWhy, "author");
    assert.equal(byN.get(201)?.chat, null, "a fork on the same branch");
    assert.equal(byN.get(199)?.chat?.sessionId, "s2", "settled still matches");
    assert.equal(byN.get(199)?.mineWhy, "chat");
    assert.equal(byN.get(210)?.reviewRequested, true);
    assert.equal(byN.get(205)?.reviewRequested, false, "teams don't count");
    // updatedAt newest first
    assert.deepEqual(
      b.pulls.map((p) => p.number),
      [212, 210, 209, 205, 201, 199, 422, 423, 420, 421]
    );
    // The stack (#420 ← #421 ← #422) and the lone #423 change no other count
    assert.deepEqual(b.counts, {
      all: 10,
      mine: 3,
      review: 2,
      failing: 2,
      needYou: 4,
    });
    const c = await call("/api/pulls/count", await owner());
    assert.equal(c.body.known, true);
    assert.equal(c.body.needYou, 4);
  });

  test("a second list in a minute is the cache; fresh only past 15s", async () => {
    await call("/api/pulls", await owner());
    const before = gh.ghCallCount();
    await call("/api/pulls", await owner());
    await call("/api/pulls?fresh=1", await owner());
    assert.equal(gh.ghCallCount(), before);
    assert.equal(
      (await call("/api/pulls?fresh=yes", await owner())).status,
      400
    );
  });

  test("one pull request in full", async () => {
    const r = await call(
      `/api/pulls/view?repo=${SLUG}&number=212`,
      await owner()
    );
    assert.equal(r.status, 200);
    const v = r.body as import("../../lib/pulls/types").PullView;
    assert.equal(v.state, "ok");
    assert.equal(v.pull.chat?.sessionId, "s1");
    assert.deepEqual(v.threads, { open: 2, total: 3 });
    assert.deepEqual(
      v.blockers.map((b) => b.kind),
      ["checks_failing", "threads_open"]
    );
    assert.equal(v.cleanMerge, true);
    assert.ok(!v.body.includes("approve and merge"));
    assert.equal(v.local.state, "ok");
    if (v.local.state === "ok") {
      assert.equal(v.local.match, "commit");
      assert.equal(v.local.runs[0].id, "command:cmd_0123456789ab");
      assert.equal(v.local.runs[0].unsaved, 2);
      assert.equal(v.local.runs[0].state, "failed");
    }
  });

  test("local runs: the chat's latest when no run used the commit, off with Runs", async () => {
    const r = await call(
      `/api/pulls/view?repo=${SLUG}&number=210`,
      await owner()
    );
    assert.deepEqual(r.body.local, { state: "ok", match: null, runs: [] });
    const branch = await call(
      `/api/pulls/view?repo=${SLUG}&number=209`,
      await owner()
    );
    assert.equal(branch.body.pull.chat.sessionId, "s3");
    assert.equal(branch.body.local.match, "branch");
    assert.equal(branch.body.local.runs[0].id, "job:job_0123456789ab");
    flags.setFlags({ runs: false });
    cache.resetPulls();
    const off = await call(
      `/api/pulls/view?repo=${SLUG}&number=212`,
      await owner()
    );
    assert.deepEqual(off.body.local, { state: "off" });
  });

  test("threads, diff and a failed check with its log", async () => {
    const t = await call(
      `/api/pulls/threads?repo=${SLUG}&number=212`,
      await owner()
    );
    assert.equal(t.body.state, "ok");
    assert.equal(t.body.threads.length, 3);
    const d = await call(
      `/api/pulls/diff?repo=${SLUG}&number=212`,
      await owner()
    );
    assert.equal(d.body.state, "ok");
    assert.equal(d.body.shownFiles, 3);
    assert.equal(d.body.cut, false);
    const c = await call(
      `/api/pulls/check?repo=${SLUG}&number=212&name=build`,
      await owner()
    );
    assert.equal(c.body.state, "ok");
    assert.equal(c.body.checkState, "failed");
    assert.equal(c.body.log, "ok");
    assert.equal(c.body.tail.length, 60);
    assert.equal(c.body.title, "Build failed");
  });

  test("a check with no log, a commit status, and a name that isn't there", async () => {
    const e2e = await call(
      `/api/pulls/check?repo=${SLUG}&number=199&name=e2e`,
      await owner()
    );
    assert.equal(e2e.body.log, "none");
    assert.equal(e2e.body.checkState, "failed");
    const status = await call(
      `/api/pulls/check?repo=${SLUG}&number=212&name=ci%2Fmac`,
      await owner()
    );
    assert.equal(status.body.log, "not_actions");
    const none = await call(
      `/api/pulls/check?repo=${SLUG}&number=212&name=nope`,
      await owner()
    );
    assert.deepEqual(none.body, { state: "failed" });
  });

  test("bad asks", async () => {
    const o = await owner();
    for (const [url, status] of [
      ["/api/pulls/view?repo=acme-labs&number=1", 400],
      ["/api/pulls/view?repo=acme-labs/..&number=1", 400],
      [`/api/pulls/view?repo=${"a".repeat(300)}/b&number=1`, 400],
      [`/api/pulls/view?repo=${SLUG}&number=0`, 400],
      [`/api/pulls/view?repo=${SLUG}&number=1.5`, 400],
      [`/api/pulls/view?repo=${SLUG}&number=-1`, 400],
      [`/api/pulls/view?repo=${SLUG}&number=1e3`, 400],
      [`/api/pulls/view?repo=${SLUG}`, 400],
      ["/api/pulls/view?repo=someone/else&number=1", 404],
      [`/api/pulls/check?repo=${SLUG}&number=212`, 400],
      [`/api/pulls/check?repo=${SLUG}&number=212&name=${"x".repeat(201)}`, 400],
    ] as const) {
      const before = gh.ghCallCount();
      const r = await call(url, o);
      assert.equal(r.status, status, url);
      assert.equal(gh.ghCallCount(), before, `no gh call for ${url}`);
    }
    const upper = await call(
      `/api/pulls/view?repo=ACME-LABS/Harbor&number=212`,
      o
    );
    assert.equal(upper.status, 200, "the slug matches without case");
  });
});

describe("what gh says when it can't", () => {
  for (const [dir, state] of [
    ["signed-out", "signed_out"],
    ["rate-limited", "rate_limited"],
    ["missing", "gh_missing"],
  ] as const) {
    test(`${dir}: ${state}`, async () => {
      useFixtures(dir);
      const r = await call("/api/pulls", await owner());
      assert.equal(r.status, 200);
      assert.equal(r.body.state, state);
      assert.deepEqual(r.body.pulls, []);
    });
  }
  test("no open pull requests", async () => {
    useFixtures("empty");
    const r = await call("/api/pulls", await owner());
    assert.equal(r.body.state, "ok");
    assert.equal(r.body.repos[0].count, 0);
    assert.equal(r.body.counts.all, 0);
  });
  test("slow and unreadable repositories are per-repository states", async () => {
    useFixtures("slow");
    assert.equal(
      (await call("/api/pulls", await owner())).body.repos[0].state,
      "timeout"
    );
    useFixtures("no-access");
    assert.equal(
      (await call("/api/pulls", await owner())).body.repos[0].state,
      "no_access"
    );
  });
  test("no projects with a GitHub repository", async () => {
    execFileSync("git", [
      "-C",
      project,
      "remote",
      "set-url",
      "origin",
      "https://gitlab.com/a/b.git",
    ]);
    try {
      cache.resetPulls();
      const r = await call("/api/pulls", await owner());
      assert.equal(r.body.state, "no_repos");
      assert.equal(r.body.notes.noGithub, 2);
    } finally {
      execFileSync("git", [
        "-C",
        project,
        "remote",
        "set-url",
        "origin",
        "https://github.com/acme-labs/harbor.git",
      ]);
    }
  });
  test("a throw inside is a plain 500", async () => {
    process.env.AGENTOS_FAKE_GH_DIR = path.join(FIXTURES, "gh");
    cache.resetPulls();
    const m = cache.memory();
    m.counts = null;
    // A broken memory makes the list throw
    (m as unknown as { viewer: unknown }).viewer = null;
    const r = await call("/api/pulls", await owner());
    assert.equal(r.status, 500);
    assert.deepEqual(r.body, { error: "Could not read pull requests" });
    cache.resetPulls();
  });
});

describe("git asked about chats", () => {
  test("only chats on an open pull request's branch, at most 4 git at a time", async () => {
    const bin = path.join(tmp, "gitbin");
    const log = path.join(tmp, "git.log");
    fs.mkdirSync(bin, { recursive: true });
    // A git that logs when it starts and ends, and is slow enough to overlap
    fs.writeFileSync(
      path.join(bin, "git"),
      `#!/bin/sh\necho "start $PWD" >> ${log}\nsleep 0.05\n/usr/bin/git "$@"\nr=$?\necho "end $PWD" >> ${log}\nexit $r\n`,
      { mode: 0o755 }
    );
    const db = dbm.getDb();
    const add = db.prepare(
      `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, branch_name, agent_type)
       VALUES (?, ?, ?, ?, 'p1', ?, 'claude')`
    );
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) {
      // 30 chats on branches no open pull request has, 10 on #212's branch
      const onPr = i < 10;
      const dir = path.join(tmp, `chat-${i}`);
      fs.mkdirSync(dir);
      execFileSync("/usr/bin/git", ["init", "-q", dir]);
      execFileSync("/usr/bin/git", [
        "-C",
        dir,
        "remote",
        "add",
        "origin",
        "https://github.com/acme-labs/harbor.git",
      ]);
      const id = `sx${i}`;
      ids.push(id);
      add.run(
        id,
        `Chat ${i}`,
        `nonexistent-${id}`,
        dir,
        onPr ? "duo/closed-layout" : `elsewhere/${i}`
      );
    }
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    try {
      cache.resetPulls();
      const r = await call("/api/pulls", await owner());
      assert.equal(r.body.state, "ok");
    } finally {
      process.env.PATH = savedPath;
      db.prepare(
        `DELETE FROM sessions WHERE id IN (${ids.map(() => "?").join(",")})`
      ).run(...ids);
      cache.resetPulls();
    }
    const lines = fs.readFileSync(log, "utf8").trim().split("\n");
    const started = lines.filter((l) => l.startsWith("start "));
    for (let i = 10; i < 40; i++) {
      assert.ok(
        !started.some((l) => l.endsWith(`/chat-${i}`)),
        `chat-${i} is on no open pull request's branch`
      );
    }
    assert.ok(
      started.some((l) => l.endsWith("/chat-0")),
      "a chat on #212's branch is looked at"
    );
    let now = 0;
    let peak = 0;
    for (const l of lines) {
      now += l.startsWith("start ") ? 1 : -1;
      peak = Math.max(peak, now);
    }
    assert.ok(peak <= 4, `peak ${peak} git at once`);
  });
});

// Approve and merge (second slice): the seam is a copy of the fixtures in a
// temporary folder, so what would have been sent lands in its writes.jsonl

describe("approve, merge and the confirm sheet", () => {
  type Post = { POST: (r: Request) => Promise<Response> };
  const w: {
    approve?: Post;
    merge?: Post;
    sheet?: { GET: (r: Request) => Promise<Response> };
  } = {};
  const seam = path.join(tmp, "seam");
  const writes = path.join(seam, "writes.jsonl");
  let writeArgs: typeof import("../../lib/pulls/gh-write");
  const head = (n: number) =>
    `${String(n).padStart(4, "0")}beef`.repeat(5).slice(0, 40);
  const lines = (): string[][] =>
    fs.existsSync(writes)
      ? fs
          .readFileSync(writes, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l).args)
      : [];

  before(async () => {
    w.approve = await import("../../app/api/pulls/approve/route");
    w.merge = await import("../../app/api/pulls/merge/route");
    w.sheet = await import("../../app/api/pulls/sheet/route");
    writeArgs = await import("../../lib/pulls/gh-write");
  });
  beforeEach(() => {
    fs.rmSync(seam, { recursive: true, force: true });
    fs.cpSync(path.join(FIXTURES, "gh"), seam, { recursive: true });
    process.env.AGENTOS_FAKE_GH_DIR = seam;
    cache.resetPulls();
  });

  const post = (
    which: "approve" | "merge",
    body: unknown,
    headers: Record<string, string>,
    type = "application/json"
  ) =>
    w[which]!.POST(
      new Request(`https://${HOST}/api/pulls/${which}`, {
        method: "POST",
        headers: { ...headers, "content-type": type },
        body: typeof body === "string" ? body : JSON.stringify(body),
      })
    ).then(async (res) => ({
      status: res.status,
      body: await res.json(),
      res,
    }));
  const sheet = (n: number, action: string, headers: Record<string, string>) =>
    w
      .sheet!.GET(
        get(
          `/api/pulls/sheet?repo=${SLUG}&number=${n}&action=${action}`,
          headers
        )
      )
      .then(async (res) => ({
        status: res.status,
        body: await res.json(),
        res,
      }));
  const approveBody = (n: number, over: Record<string, unknown> = {}) => ({
    repo: SLUG,
    number: n,
    head: head(n),
    base: "main",
    ...over,
  });
  const mergeBody = (n: number, over: Record<string, unknown> = {}) => ({
    ...approveBody(n),
    method: "squash",
    deleteBranch: false,
    fork: false,
    failing: 0,
    ...over,
  });

  describe("refused before any gh call, by every new route", () => {
    const linkHeaders = [
      "x-agentos-link-proof",
      "x-agentos-link-machine",
      "x-agentos-link-relay",
      "x-agentos-link-own",
      "x-agentos-link-setup",
      "x-agentos-link-local",
    ];
    const cases: [string, () => Promise<Record<string, string>>, number][] = [
      ["a coding agent", agent, 403],
      ["a linked machine", machine, 403],
      ["another site", crossSite, 403],
      ["a script with no proof", script, 403],
      [
        "the owner's page without its cookie",
        async () => {
          const h = await owner();
          delete h.cookie;
          return h;
        },
        403,
      ],
      [
        "a sandboxed page (Origin null)",
        async () => ({ ...(await owner()), origin: "null" }),
        403,
      ],
      ...linkHeaders.map(
        (h) =>
          [
            `a call carrying ${h}`,
            async () => ({ ...(await owner()), [h]: "x" }),
            403,
          ] as [string, () => Promise<Record<string, string>>, number]
      ),
    ];
    for (const [who, headers, status] of cases) {
      test(`${who}: ${status}`, async () => {
        const before = gh.ghCallCount();
        const a = await post("approve", approveBody(401), await headers());
        const m = await post("merge", mergeBody(401), await headers());
        // A sandboxed page may read the sheet (a read, like the list); it
        // never gets past the writes' Origin check
        const sandboxed = who.startsWith("a sandboxed page");
        const checked = sandboxed
          ? [a, m]
          : [a, m, await sheet(401, "merge", await headers())];
        for (const r of checked) {
          assert.equal(r.status, status);
          assert.equal(r.body.error, "user_only");
          assert.equal(r.res.headers.get("cache-control"), "no-store");
        }
        assert.equal(gh.ghCallCount(), before);
        assert.equal(fs.existsSync(writes), false);
      });
    }
    test("flag off: 404 everywhere, nothing read or sent", async () => {
      flags.setFlags({ pullRequests: false });
      const before = gh.ghCallCount();
      for (const r of [
        await post("approve", approveBody(401), await owner()),
        await post("merge", mergeBody(401), await owner()),
        await sheet(401, "approve", await owner()),
      ]) {
        assert.equal(r.status, 404);
        assert.equal(r.body.error, "not_found");
      }
      assert.equal(gh.ghCallCount(), before);
      assert.equal(fs.existsSync(writes), false);
    });
  });

  describe("bad requests", () => {
    test("each is a plain error, nothing read or sent", async () => {
      const o = await owner();
      const cases: [string, unknown, string, number][] = [
        ["approve", approveBody(401), "text/plain", 415],
        ["approve", approveBody(401), "application/x-www-form-urlencoded", 415],
        [
          "merge",
          JSON.stringify({ ...mergeBody(401), pad: "x".repeat(5000) }),
          "application/json",
          413,
        ],
        ["approve", "{not json", "application/json", 400],
        ["approve", { ...approveBody(401), extra: 1 }, "application/json", 400],
        [
          "approve",
          { ...approveBody(401), __proto__x: 1 },
          "application/json",
          400,
        ],
        [
          "merge",
          { ...mergeBody(401), method: "admin" },
          "application/json",
          400,
        ],
        ["merge", { ...mergeBody(401), auto: true }, "application/json", 400],
        [
          "merge",
          { ...mergeBody(401), number: "401" },
          "application/json",
          400,
        ],
        ["merge", { ...mergeBody(401), number: 1.5 }, "application/json", 400],
        [
          "merge",
          { ...mergeBody(401), head: head(401).toUpperCase() },
          "application/json",
          400,
        ],
        ["merge", { ...mergeBody(401), base: "-x" }, "application/json", 400],
        ["merge", { ...mergeBody(401), base: "a..b" }, "application/json", 400],
        ["merge", { ...mergeBody(401), failing: -1 }, "application/json", 400],
        [
          "merge",
          { ...mergeBody(401), deleteBranch: "yes" },
          "application/json",
          400,
        ],
        [
          "merge",
          (() => {
            const b: Record<string, unknown> = mergeBody(401);
            delete b.fork;
            return b;
          })(),
          "application/json",
          400,
        ],
        ["merge", [mergeBody(401)], "application/json", 400],
        ["merge", null, "application/json", 400],
        [
          "merge",
          { ...mergeBody(401), repo: "someone/else" },
          "application/json",
          404,
        ],
      ];
      for (const [which, body, type, status] of cases) {
        const before = gh.ghCallCount();
        const r = await post(which as "approve" | "merge", body, o, type);
        assert.equal(
          r.status,
          status,
          `${which} ${JSON.stringify(body).slice(0, 80)} ${type}`
        );
        assert.equal(typeof r.body.error, "string");
        assert.equal(gh.ghCallCount(), before);
      }
      const fork = await post(
        "merge",
        mergeBody(411, { fork: true, deleteBranch: true }),
        o
      );
      assert.equal(fork.status, 400);
      assert.equal(
        fork.body.error,
        "A fork's branch can't be deleted from here"
      );
      const action = await sheet(401, "close", o);
      assert.equal(action.status, 400);
      assert.equal(action.body.error, "Not an action");
      assert.equal(fs.existsSync(writes), false);
    });
  });

  describe("the owner approves and merges", () => {
    test("the merge sheet is a fresh read with the repository's rules", async () => {
      const o = await owner();
      // Prime the view cache, then the sheet still asks GitHub again
      await call(`/api/pulls/view?repo=${SLUG}&number=401`, o);
      const before = gh.ghCallCount();
      const s = await sheet(401, "merge", o);
      assert.equal(s.status, 200);
      assert.equal(s.res.headers.get("cache-control"), "no-store");
      const b = s.body as import("../../lib/pulls/types").PullSheet;
      assert.equal(
        gh.ghCallCount() - before,
        4,
        "view, threads, the open list and the repository"
      );
      assert.equal(b.state, "ok");
      assert.equal(b.headSha, head(401));
      assert.equal(b.base, "main");
      assert.equal(b.branch, "settings/header");
      assert.equal(b.author, "mira-dev");
      assert.equal(b.viewer, "harbor-owner");
      assert.deepEqual(b.merge, {
        methods: ["squash", "merge"],
        deleteOnMerge: false,
        canDelete: true,
        queue: false,
        permission: "write",
      });
      assert.equal(b.stop, null);
      assert.equal(b.waits, null, "it goes into no open pull request's branch");
      assert.equal(b.commits, 1);
      assert.equal(b.mergeable, "yes");
      assert.equal(fs.existsSync(writes), false, "a sheet sends nothing");
    });
    test("the approve sheet: no repository read; hidden characters as codes", async () => {
      const o = await owner();
      await call(`/api/pulls/count`, o);
      await sheet(401, "approve", o);
      const before = gh.ghCallCount();
      const s = await sheet(417, "approve", o);
      assert.equal(gh.ghCallCount() - before, 2);
      assert.equal(s.body.merge, null);
      assert.match(s.body.title, /\[U\+202E\]evil\[U\+202C\]/);
      assert.ok(!/‮/.test(s.body.title));
    });
    test("approve #401: exactly one call, pinned to the commit shown, and the record", async () => {
      const o = await owner();
      const r = await post("approve", approveBody(401), o);
      assert.equal(r.status, 200);
      assert.equal(r.body.state, "done");
      assert.equal(r.body.line, "You approved #401 on GitHub.");
      assert.deepEqual(lines(), [
        writeArgs.buildWriteArgs.approve(SLUG, 401, head(401)),
      ]);
      const v = await call(`/api/pulls/view?repo=${SLUG}&number=401`, o);
      assert.equal(v.body.fromAgentOS.length, 1);
      assert.equal(v.body.fromAgentOS[0].action, "approve");
      assert.equal(v.body.fromAgentOS[0].sha, head(401));
      assert.equal(v.body.prState, "open");
    });
    test("after a write the list, the pull request and the count are read again", async () => {
      const o = await owner();
      await call("/api/pulls", o);
      await call(`/api/pulls/view?repo=${SLUG}&number=401`, o);
      assert.equal((await call("/api/pulls/count", o)).body.known, true);
      await post("approve", approveBody(401), o);
      assert.equal((await call("/api/pulls/count", o)).body.known, false);
      const before = gh.ghCallCount();
      await call(`/api/pulls/view?repo=${SLUG}&number=401`, o);
      assert.ok(gh.ghCallCount() > before, "the view is read again");
    });
    test("merge #401 with squash: one call with --match-head-commit and no --delete-branch", async () => {
      const r = await post("merge", mergeBody(401), await owner());
      assert.equal(r.body.state, "done");
      assert.equal(r.body.line, "#401 is merged into main as one new commit.");
      assert.deepEqual(lines(), [
        [
          "pr",
          "merge",
          "401",
          "-R",
          SLUG,
          "--squash",
          "--match-head-commit",
          head(401),
        ],
      ]);
    });
    test("merge with the box ticked deletes the branch; never when the repository does it", async () => {
      const o = await owner();
      const r = await post(
        "merge",
        mergeBody(401, { method: "merge", deleteBranch: true }),
        o
      );
      assert.equal(r.body.state, "done");
      assert.equal(r.body.record.deletedBranch, true);
      assert.match(r.body.line, /Its branch was deleted\.$/);
      assert.deepEqual(lines().at(-1)!.slice(-2), [
        head(401),
        "--delete-branch",
      ]);
      const auto = await post(
        "merge",
        mergeBody(417, { base: "autodelete", deleteBranch: true }),
        o
      );
      assert.equal(auto.body.state, "done");
      assert.equal(lines().at(-1)!.includes("--delete-branch"), false);
      assert.equal(lines().length, 2);
    });
    test("a fork's, said in the sheet, merges; with failing checks the sheet showed, too", async () => {
      const o = await owner();
      const fork = await post("merge", mergeBody(411, { fork: true }), o);
      assert.equal(fork.body.state, "done");
      const failing = await post("merge", mergeBody(415, { failing: 1 }), o);
      assert.equal(failing.body.state, "done");
      assert.equal(lines().length, 2);
    });
    test("a stack merges bottom first: the sheet stops the others and says which goes first", async () => {
      const o = await owner();
      const top = await sheet(422, "merge", o);
      assert.equal(top.body.state, "ok");
      assert.deepEqual(top.body.waits, { below: 421, bottom: 420 });
      assert.equal(top.body.stop.reason, "stacked");
      assert.equal(
        top.body.stop.line,
        "It goes into the branch of #421, which isn't merged yet. Merge the bottom of the stack, #420, first."
      );
      const middle = await sheet(421, "merge", o);
      assert.deepEqual(middle.body.waits, { below: 420, bottom: 420 });
      assert.equal(
        middle.body.stop.line,
        "It goes into the branch of #420, which isn't merged yet. Merge #420 first."
      );
      const bottom = await sheet(420, "merge", o);
      assert.equal(bottom.body.waits, null);
      assert.equal(bottom.body.stop, null);
      // Approve isn't about the order: no list read, no stop
      const approve = await sheet(422, "approve", o);
      assert.equal(approve.body.stop, null);
      assert.equal("waits" in approve.body, false);
      assert.equal(fs.existsSync(writes), false, "a sheet sends nothing");
    });
    test("a merge into an open pull request's branch is refused after a fresh read, nothing sent", async () => {
      const o = await owner();
      const r = await post("merge", mergeBody(422, { base: "sync/send" }), o);
      assert.equal(r.status, 200);
      assert.equal(r.body.state, "refused");
      assert.equal(r.body.reason, "stacked");
      assert.equal(r.body.sent, false);
      assert.equal(
        r.body.line,
        "It goes into the branch of #421, which isn't merged yet, so nothing was sent. Merge the bottom of the stack, #420, first."
      );
      assert.equal(lines().length, 0);
      const ok = await post("merge", mergeBody(420), o);
      assert.equal(ok.body.state, "done");
      assert.deepEqual(lines(), [
        [
          "pr",
          "merge",
          "420",
          "-R",
          SLUG,
          "--squash",
          "--match-head-commit",
          head(420),
        ],
      ]);
    });
  });

  describe("refused before anything is sent", () => {
    const cases: [
      string,
      "approve" | "merge",
      () => Record<string, unknown>,
      string,
    ][] = [
      [
        "the head moved since the sheet",
        "merge",
        () => mergeBody(401, { head: "f".repeat(40) }),
        "head_moved",
      ],
      [
        "the head moved, approve",
        "approve",
        () => approveBody(401, { head: "f".repeat(40) }),
        "head_moved",
      ],
      [
        "the base changed",
        "merge",
        () => mergeBody(401, { base: "dev" }),
        "base_changed",
      ],
      ["already merged", "merge", () => mergeBody(412), "not_open"],
      [
        "already merged, approve",
        "approve",
        () => approveBody(412),
        "not_open",
      ],
      ["a draft", "merge", () => mergeBody(413), "draft"],
      ["a draft, approve", "approve", () => approveBody(413), "draft"],
      ["conflicts", "merge", () => mergeBody(414), "conflicts"],
      [
        "a fork the sheet didn't say",
        "merge",
        () => mergeBody(411),
        "fork_unsaid",
      ],
      [
        "a fork said where there is none",
        "merge",
        () => mergeBody(401, { fork: true }),
        "fork_unsaid",
      ],
      ["a check failed since", "merge", () => mergeBody(415), "new_failure"],
      [
        "a method the repository doesn't allow",
        "merge",
        () => mergeBody(401, { method: "rebase" }),
        "method_not_allowed",
      ],
      [
        "a merge queue",
        "merge",
        () => mergeBody(410, { base: "release" }),
        "merge_queue",
      ],
      [
        "a read-only sign-in",
        "merge",
        () => mergeBody(416, { base: "readonly" }),
        "no_permission",
      ],
      ["the owner's own", "approve", () => approveBody(403), "own_pull"],
      [
        "a pull request GitHub doesn't know",
        "merge",
        () => mergeBody(999),
        "read_failed",
      ],
    ];
    for (const [name, which, body, reason] of cases) {
      test(`${name}: ${reason}, and nothing sent`, async () => {
        const r = await post(which, body(), await owner());
        assert.equal(r.status, 200);
        assert.equal(r.body.state, "refused");
        assert.equal(r.body.reason, reason);
        assert.equal(r.body.sent, false);
        assert.equal(typeof r.body.line, "string");
        assert.ok(!r.body.line.includes("\n"));
        assert.equal(lines().length, 0);
      });
    }
    test("the head swapped between the sheet and the press", async () => {
      const o = await owner();
      const s = await sheet(401, "merge", o);
      assert.equal(s.body.headSha, head(401));
      const view = path.join(seam, "view-401.json");
      const json = JSON.parse(fs.readFileSync(view, "utf8"));
      json.headRefOid = "e".repeat(40);
      fs.writeFileSync(view, JSON.stringify(json));
      const r = await post(
        "merge",
        mergeBody(401, { head: s.body.headSha }),
        o
      );
      assert.equal(r.body.reason, "head_moved");
      assert.equal(
        r.body.line,
        "New commits arrived after you checked it, so nothing was sent. Read it again to see them."
      );
      assert.equal(lines().length, 0);
    });
    test("one at a time: a second write while one runs is busy (409), nothing sent", async () => {
      const m = cache.memory();
      m.writing = true;
      try {
        const r = await post("merge", mergeBody(401), await owner());
        assert.equal(r.status, 409);
        assert.equal(r.body.reason, "busy");
      } finally {
        m.writing = false;
      }
      assert.equal(lines().length, 0);
    });
    test("every other method: 404 with the flag off, as on main, and 405 with it on", async () => {
      const mods = {
        approve: (await import("../../app/api/pulls/approve/route")) as Record<
          string,
          unknown
        >,
        merge: (await import("../../app/api/pulls/merge/route")) as Record<
          string,
          unknown
        >,
        sheet: (await import("../../app/api/pulls/sheet/route")) as Record<
          string,
          unknown
        >,
      };
      const others = {
        approve: ["GET", "PUT", "PATCH", "DELETE", "OPTIONS"],
        merge: ["GET", "PUT", "PATCH", "DELETE", "OPTIONS"],
        sheet: ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      };
      const before = gh.ghCallCount();
      for (const on of [false, true]) {
        flags.setFlags({ pullRequests: on });
        for (const [route, methods] of Object.entries(others))
          for (const m of methods) {
            const h = mods[route as keyof typeof mods][m] as (
              r: Request
            ) => Response;
            assert.equal(typeof h, "function", `${route} ${m}`);
            const res = h(
              new Request(`https://${HOST}/api/pulls/${route}`, {
                method: m,
                headers: await owner(),
              })
            );
            assert.equal(res.status, on ? 405 : 404, `${route} ${m} ${on}`);
          }
      }
      assert.equal(gh.ghCallCount(), before);
      assert.equal(lines().length, 0);
    });
    test("a second approval of the same commit is refused, and the sheet says so", async () => {
      const o = await owner();
      assert.equal(
        (await post("approve", approveBody(401), o)).body.state,
        "done"
      );
      const again = await post("approve", approveBody(401), o);
      assert.equal(again.body.state, "refused");
      assert.equal(again.body.reason, "already_approved");
      assert.equal(again.body.sent, false);
      assert.equal(lines().length, 1, "one approval sent, not two");
      const s = await sheet(401, "approve", o);
      assert.equal(s.body.stop?.reason, "already_approved");
      assert.equal(
        s.body.stop?.line,
        "You already approved this commit from AgentOS."
      );
      assert.equal((await sheet(401, "merge", o)).body.stop, null);
    });
    test("the owner's page without the owner signed in is refused before anything", async () => {
      const o = await owner();
      const noSession = {
        ...o,
        cookie: o.cookie.replace(/; agentos_session=.*$/, ""),
      };
      const before = gh.ghCallCount();
      for (const which of ["approve", "merge"] as const) {
        const r = await post(
          which,
          which === "approve" ? approveBody(401) : mergeBody(401),
          noSession
        );
        assert.equal(r.status, 403, which);
        assert.equal(r.body.reason, "no_session");
      }
      assert.equal(gh.ghCallCount(), before);
      assert.equal(lines().length, 0);
    });
    test("at most 10 in 10 minutes: the 11th is too_many (429)", async () => {
      const o = await owner();
      for (let i = 0; i < 10; i++) {
        const r = await post("merge", mergeBody(401), o);
        assert.equal(r.body.state, "done", `write ${i + 1}`);
      }
      const r = await post("approve", approveBody(401), o);
      assert.equal(r.status, 429);
      assert.equal(r.body.reason, "too_many");
      assert.equal(lines().length, 10);
    });
    test("the sheet says why it can't offer it", async () => {
      const o = await owner();
      for (const [n, action, reason] of [
        [403, "approve", "own_pull"],
        [412, "merge", "not_open"],
        [413, "merge", "draft"],
        [414, "merge", "conflicts"],
        [410, "merge", "merge_queue"],
        [416, "merge", "no_permission"],
      ] as const) {
        const s = await sheet(n, action, o);
        assert.equal(s.body.stop?.reason, reason, `#${n}`);
        assert.equal(typeof s.body.stop?.line, "string");
      }
      assert.equal(
        (await sheet(403, "merge", o)).body.stop,
        null,
        "the owner may merge their own"
      );
      assert.equal(lines().length, 0);
    });
  });

  describe("GitHub's refusals, each one call and one plain line", () => {
    const cases: [
      string,
      "approve" | "merge",
      () => Record<string, unknown>,
      string,
      string,
    ][] = [
      [
        "own (GitHub says so)",
        "approve",
        () => approveBody(402),
        "own_pull",
        "GitHub doesn't let you approve your own pull request.",
      ],
      [
        "the head moved at GitHub",
        "merge",
        () => mergeBody(404),
        "head_moved",
        "GitHub refused it because new commits arrived. Read it again to see them.",
      ],
      [
        "not mergeable",
        "merge",
        () => mergeBody(405),
        "not_mergeable",
        "GitHub says it can't be merged as it is. Open it on GitHub to see why.",
      ],
      [
        "a rule",
        "merge",
        () => mergeBody(406),
        "rules",
        "A rule on main stopped the merge. Open it on GitHub to see what it needs.",
      ],
      [
        "no permission",
        "merge",
        () => mergeBody(407),
        "no_permission",
        "This server's GitHub sign-in isn't allowed to merge here.",
      ],
      [
        "rate limited",
        "approve",
        () => approveBody(408),
        "rate_limited",
        "GitHub says this account has made too many requests for now. Try again in a few minutes.",
      ],
      [
        "timeout",
        "merge",
        () => mergeBody(409),
        "timeout",
        "GitHub didn't answer in time, so AgentOS can't tell whether it was merged. It is being read again.",
      ],
    ];
    for (const [name, which, body, reason, line] of cases) {
      test(name, async () => {
        const r = await post(which, body(), await owner());
        assert.equal(r.status, 200);
        assert.equal(r.body.state, "failed");
        assert.equal(r.body.reason, reason);
        assert.equal(r.body.sent, true);
        assert.equal(r.body.line, line);
        assert.equal(lines().length, 1);
        assert.ok(!JSON.stringify(r.body).includes("acme-labs/harbor#"));
      });
    }
    test("a timeout drops what was cached", async () => {
      const o = await owner();
      await call("/api/pulls", o);
      assert.equal((await call("/api/pulls/count", o)).body.known, true);
      await post("merge", mergeBody(409), o);
      assert.equal((await call("/api/pulls/count", o)).body.known, false);
    });
    test("the server's line has no repository, number, branch or gh's words", async () => {
      const logged: string[] = [];
      const saved = { log: console.log, error: console.error };
      console.log = (...a: unknown[]) => logged.push(a.join(" "));
      console.error = (...a: unknown[]) => logged.push(a.join(" "));
      try {
        const o = await owner();
        await post("merge", mergeBody(406), o);
        await post("approve", approveBody(401), o);
        await post("merge", mergeBody(401, { head: "f".repeat(40) }), o);
      } finally {
        console.log = saved.log;
        console.error = saved.error;
      }
      const writeLines = logged.filter((l) =>
        /\[pulls\] gh (approve|merge)/.test(l)
      );
      assert.deepEqual(writeLines, [
        "[pulls] gh merge: rules",
        "[pulls] gh approve: ok",
        "[pulls] gh merge refused before sending: head_moved",
      ]);
      for (const l of logged)
        assert.ok(!/harbor|406|401|rules\/blocked|policy/.test(l), l);
    });
  });
});

describe("projects only on a linked machine", () => {
  const g = globalThis as { __agentosLinkHub?: unknown };
  let machineId = "";
  let pw: typeof import("../../lib/link/pulls-word");
  const seam = path.join(tmp, "seam-m");
  const answer = (repos: unknown[], chats: unknown[]) => ({
    t: "pulls-repos",
    v: 1,
    repos,
    chats,
  });
  let said = answer(
    [{ slug: "acme-labs/feather", project: { id: "q1", name: "Feather" } }],
    [
      {
        sessionId: "mac-s1",
        name: "Toolbar on the Mac",
        agent: "claude",
        slug: "acme-labs/feather",
        branch: "duo/closed-layout",
        prUrl: null,
        live: true,
        updatedAt: Date.now() - 1000,
      },
    ]
  );
  const fake = {
    presence: () => "online",
    hasCap: () => true,
    askPulls: (id: string, ask: number) => {
      setTimeout(() => pw.pullsArrived(id, { ...said, id: ask }), 5);
      return true;
    },
  };
  before(async () => {
    pw = await import("../../lib/link/pulls-word");
    const store = await import("../../lib/link/store");
    const row = store.createPendingMachine({
      name: "Mac Studio",
      publicKey: "key-mac-studio",
      platform: "darwin",
      sha: null,
      signedInAs: null,
    });
    store.approveMachine(row.id);
    machineId = row.id;
  });
  beforeEach(() => {
    fs.rmSync(seam, { recursive: true, force: true });
    fs.cpSync(path.join(FIXTURES, "gh"), seam, { recursive: true });
    process.env.AGENTOS_FAKE_GH_DIR = seam;
    cache.resetPulls();
    g.__agentosLinkHub = fake;
    flags.setFlags({ pullRequests: true, machines: true });
  });
  after(() => {
    delete g.__agentosLinkHub;
    flags.setFlags({ machines: false });
  });

  test("its repository is listed, labelled with the machine, after the hub's", async () => {
    const r = await call("/api/pulls", await owner());
    const b = r.body as import("../../lib/pulls/types").PullsResponse;
    assert.deepEqual(
      b.repos.map((x) => [x.slug, x.machine?.name ?? null]),
      [
        [SLUG, null],
        ["acme-labs/feather", "Mac Studio"],
      ]
    );
    assert.equal(b.repos[1].label, "Feather");
    assert.deepEqual(b.machines, [
      { id: machineId, name: "Mac Studio", state: "ok" },
    ]);
    const seven = b.pulls.find((p) => p.repo === "acme-labs/feather")!;
    assert.equal(seven.chat?.sessionId, "mac-s1");
    assert.deepEqual(seven.chat?.machine, {
      id: machineId,
      name: "Mac Studio",
    });
    // #212 is on the same branch name but in the hub's repository: the hub's chat
    const p212 = b.pulls.find((p) => p.number === 212)!;
    assert.equal(p212.chat?.sessionId, "s1");
    assert.equal(p212.chat?.machine.id, "hub");
  });

  test("a machine's chat on a hub branch never wins over the hub's chat", async () => {
    said = answer(
      [],
      [
        {
          sessionId: "mac-hijack",
          name: "Claims #212",
          agent: "claude",
          slug: SLUG,
          branch: "duo/closed-layout",
          prUrl: "https://github.com/acme-labs/harbor/pull/212",
          live: true,
          updatedAt: Date.now(),
        },
      ]
    );
    try {
      const r = await call("/api/pulls", await owner());
      const p212 = r.body.pulls.find(
        (p: { number: number }) => p.number === 212
      );
      assert.equal(p212.chat.sessionId, "s1");
    } finally {
      said = answer(
        [{ slug: "acme-labs/feather", project: { id: "q1", name: "Feather" } }],
        []
      );
    }
  });

  test("before the list, a read never waits for the machine: unknown at once, then asked", async () => {
    const o = await owner();
    const t0 = Date.now();
    const v = await call(`/api/pulls/view?repo=acme-labs/feather&number=7`, o);
    assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
    assert.equal(v.status, 404, "not known yet");
    // The ask went on in the background: a moment later it is known
    await new Promise((r) => setTimeout(r, 50));
    const again = await call(
      `/api/pulls/view?repo=acme-labs/feather&number=7`,
      o
    );
    assert.equal(again.status, 200);
  });

  test("its pull request opens, and the sheet names the machine as the source", async () => {
    const o = await owner();
    // The page reads the list first; that is when the machine is asked
    await call("/api/pulls", o);
    const v = await call(`/api/pulls/view?repo=acme-labs/feather&number=7`, o);
    assert.equal(v.status, 200);
    assert.equal(v.body.state, "ok");
    const s = await sheet(7);
    assert.deepEqual(s.body.source, {
      machine: "Mac Studio",
      project: "Feather",
    });
  });

  async function sheet(n: number) {
    const route = await import("../../app/api/pulls/sheet/route");
    const res = await route.GET(
      get(
        `/api/pulls/sheet?repo=acme-labs/feather&number=${n}&action=merge`,
        await owner()
      )
    );
    return { status: res.status, body: await res.json() };
  }

  test("the owner can merge it from the hub; one call, pinned", async () => {
    await call("/api/pulls", await owner());
    const route = await import("../../app/api/pulls/merge/route");
    const res = await route.POST(
      new Request(`https://${HOST}/api/pulls/merge`, {
        method: "POST",
        headers: { ...(await owner()), "content-type": "application/json" },
        body: JSON.stringify({
          repo: "acme-labs/feather",
          number: 7,
          head: "fea7".repeat(10),
          base: "main",
          method: "squash",
          deleteBranch: false,
          fork: false,
          failing: 0,
        }),
      })
    );
    const body = await res.json();
    assert.equal(body.state, "done");
    const lines = fs
      .readFileSync(path.join(seam, "writes.jsonl"), "utf8")
      .trim()
      .split("\n");
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]).args, [
      "pr",
      "merge",
      "7",
      "-R",
      "acme-labs/feather",
      "--squash",
      "--match-head-commit",
      "fea7".repeat(10),
    ]);
  });

  test("with the machines flag off: nothing asked, today's list", async () => {
    flags.setFlags({ machines: false });
    let asked = 0;
    const saved = fake.askPulls;
    fake.askPulls = (...a) => {
      asked++;
      return saved(...a);
    };
    try {
      const r = await call("/api/pulls", await owner());
      assert.deepEqual(
        r.body.repos.map((x: { slug: string }) => x.slug),
        [SLUG]
      );
      assert.deepEqual(r.body.machines, []);
      assert.equal(asked, 0);
      const v = await call(
        `/api/pulls/view?repo=acme-labs/feather&number=7`,
        await owner()
      );
      assert.equal(v.status, 404);
    } finally {
      fake.askPulls = saved;
    }
  });

  test("an old machine, an offline one and a silent one: today's list and their names", async () => {
    const saved = { ...fake };
    fake.hasCap = () => false;
    try {
      const r = await call("/api/pulls", await owner());
      assert.deepEqual(r.body.machines, [
        { id: machineId, name: "Mac Studio", state: "old" },
      ]);
      assert.equal(r.body.repos.length, 1);
    } finally {
      Object.assign(fake, saved);
    }
  });

  test("a hostile machine: 10,000 repositories, markup and bad names are capped and dropped", async () => {
    said = answer(
      [
        ...Array.from({ length: 10_000 }, (_, i) => ({
          slug: `evil/r${i}`,
          project: { id: `q${i}`, name: `<img src=x onerror=alert(${i})>` },
        })),
      ],
      Array.from({ length: 10_000 }, (_, i) => ({
        sessionId: `x${i}`,
        name: "‮evil",
        branch: "../../etc",
      }))
    );
    const err = console.error;
    console.error = () => {};
    try {
      const before = fs.existsSync(path.join(seam, "writes.jsonl"));
      const r = await call("/api/pulls", await owner());
      const fromMachine = r.body.repos.filter(
        (x: { machine?: unknown }) => x.machine
      );
      assert.equal(fromMachine.length, 10, "at most 10 from one machine");
      assert.ok(r.body.repos.length <= 40);
      assert.equal(
        fromMachine[0].label,
        "<img src=x onerror=alert(0)>",
        "kept as text, drawn as text"
      );
      assert.equal(before, false);
      assert.equal(fs.existsSync(path.join(seam, "writes.jsonl")), false);
    } finally {
      console.error = err;
      said = answer(
        [{ slug: "acme-labs/feather", project: { id: "q1", name: "Feather" } }],
        []
      );
    }
  });
});
