import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-autofix-route-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.AGENTOS_DISABLE_PUSH = "1";
delete process.env.AGENTOS_DISABLE_TICKERS;
delete process.env.AGENTOS_MACHINE_MODE;
// Sign-in on (a made-up provider; nothing is fetched), as for approve
process.env.OIDC_ISSUER = "https://auth.invalid";
process.env.OIDC_CLIENT_ID = "agent-os";
process.env.OIDC_CLIENT_SECRET = "test";
process.env.AGENT_OS_PUBLIC_URL = "https://agent.example.com";
const AUTH_SECRET = "s".repeat(40);
process.env.AUTH_SECRET = AUTH_SECRET;
process.env.AGENTOS_FAKE_GH_DIR = path.join(__dirname, "../fixtures/pulls/gh");

const HOST = "agent.example.com";
const SLUG = "acme-labs/harbor";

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

async function owner(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: HOST,
    origin: `https://${HOST}`,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}; ${signedIn()}`,
  };
}

let flags: typeof import("../../lib/flags");
let cache: typeof import("../../lib/pulls/cache");
let dbm: typeof import("../../lib/db");
let sw: typeof import("../../lib/commands/switch");
let fixStore: typeof import("../../lib/pulls/autofix-store");
let history: typeof import("../../lib/push/history");
let route: { POST: (r: Request) => Promise<Response> } & Record<
  string,
  unknown
>;
let view: { GET: (r: Request) => Promise<Response> };
let list: { GET: (r: Request) => Promise<Response> };

async function post(body: unknown, headers: Record<string, string>) {
  const res = await route.POST(
    new Request(`https://${HOST}/api/pulls/autofix`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    })
  );
  return { status: res.status, body: await res.json() };
}

const row = () => fixStore.autofixStore().get(SLUG, 212);

before(async () => {
  const project = path.join(tmp, "harbor");
  fs.mkdirSync(project);
  execFileSync("git", ["init", "-q", project]);
  execFileSync("git", [
    "-C",
    project,
    "remote",
    "add",
    "origin",
    "https://github.com/acme-labs/harbor.git",
  ]);
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    cache = await import("../../lib/pulls/cache");
    sw = await import("../../lib/commands/switch");
    fixStore = await import("../../lib/pulls/autofix-store");
    history = await import("../../lib/push/history");
    route = await import("../../app/api/pulls/autofix/route");
    view = await import("../../app/api/pulls/view/route");
    list = await import("../../app/api/pulls/route");
  } finally {
    console.log = log;
  }
  const db = dbm.getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', ?)`
  ).run(project);
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, branch_name, agent_type)
     VALUES ('s1', 'Toolbar fix', 'nonexistent-s1', ?, 'p1', 'duo/closed-layout', 'claude')`
  ).run(project);
});

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  cache.resetPulls();
  flags.setFlags({ pullRequests: true, prPoller: true });
  sw.setCommandsHere(true);
  dbm.getDb().prepare(`DELETE FROM pr_autofix`).run();
});

const ON = { repo: SLUG, number: 212, on: true };
const OFF = { repo: SLUG, number: 212, on: false };

describe("POST /api/pulls/autofix: who may", () => {
  test("a chat (x-agentos-origin: agent) can't turn it on, or off", async () => {
    const agent = { ...(await owner()), "x-agentos-origin": "agent" };
    let r = await post(ON, agent);
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "user_only");
    assert.equal(row(), null);
    // On by the owner, then the chat tries to turn it off
    assert.equal((await post(ON, await owner())).status, 200);
    r = await post(OFF, agent);
    assert.equal(r.status, 403);
    assert.notEqual(row()!.onAt, null);
  });

  test("a linked machine and a script with no proof are refused", async () => {
    const machine = {
      ...(await owner()),
      "x-agentos-from-machine": "m_0123456789ab",
    };
    assert.equal((await post(ON, machine)).status, 403);
    assert.equal(
      (
        await post(ON, {
          host: "127.0.0.1:3011",
          "content-type": "application/json",
        })
      ).status,
      403
    );
    assert.equal(row(), null);
  });

  test("flag off: 404, as if the route weren't there", async () => {
    flags.setFlags({ pullRequests: false });
    const r = await post(ON, await owner());
    assert.equal(r.status, 404);
    assert.equal(row(), null);
  });

  test("other methods: 405 with the flag on", async () => {
    const res = (route.GET as () => Response)();
    assert.equal(res.status, 405);
  });

  test("bad bodies: 400", async () => {
    for (const body of [
      { ...ON, extra: 1 },
      { repo: SLUG, number: 212 },
      { ...ON, on: "yes" },
      { ...ON, number: 0 },
      { ...ON, repo: "../x" },
    ]) {
      assert.equal(
        (await post(body, await owner())).status,
        400,
        JSON.stringify(body)
      );
    }
  });
});

describe("POST /api/pulls/autofix: the owner", () => {
  test("on for the chat the server matched; the page and the list show it", async () => {
    const r = await post(ON, await owner());
    assert.equal(r.status, 200);
    assert.equal(r.body.on, true);
    assert.equal(r.body.autofix.state, "on");
    assert.equal(row()!.sessionId, "s1");
    const v = await view.GET(
      new Request(`https://${HOST}/api/pulls/view?repo=${SLUG}&number=212`, {
        headers: await owner(),
      })
    );
    const vb = await v.json();
    assert.equal(vb.autofix.on, true);
    assert.equal(vb.autofix.offer, true);
    assert.equal(vb.pull.autofix, true);
    const l = await list.GET(
      new Request(`https://${HOST}/api/pulls`, { headers: await owner() })
    );
    const lb = await l.json();
    const byN = new Map(
      (lb.pulls as { number: number; autofix?: true }[]).map((p) => [
        p.number,
        p,
      ])
    );
    assert.equal(byN.get(212)?.autofix, true);
    assert.equal(byN.get(210)?.autofix, undefined);
  });

  test("not offered: this server doesn't let sessions act by themselves", async () => {
    sw.setCommandsHere(false);
    const r = await post(ON, await owner());
    assert.equal(r.status, 409);
    assert.equal(r.body.autofix.block, "not_allowed");
    assert.equal(row(), null);
  });

  test("not offered: PR checks off", async () => {
    flags.setFlags({ prPoller: false });
    const r = await post(ON, await owner());
    assert.equal(r.status, 409);
    assert.equal(r.body.autofix.block, "poller_off");
  });

  test("not offered: no chat here wrote it", async () => {
    const r = await post({ ...ON, number: 210 }, await owner());
    assert.equal(r.status, 409);
    assert.equal(r.body.autofix.block, "no_chat");
  });

  test("off: at once, without reading GitHub, with one notice kept (not pushed)", async () => {
    await post(ON, await owner());
    const gh = await import("../../lib/pulls/gh");
    const before = gh.ghCallCount();
    const notices = history.listNotifications().items.length;
    const r = await post(OFF, await owner());
    assert.equal(r.status, 200);
    assert.equal(r.body.on, false);
    assert.equal(gh.ghCallCount(), before);
    assert.equal(row()!.onAt, null);
    assert.equal(row()!.state, "off");
    const items = history.listNotifications().items;
    assert.equal(items.length, notices + 1);
    assert.equal(items[0].title, "Auto-fix stopped on #212");
    assert.equal(items[0].body, "You turned it off.");
  });

  test("off works even where on isn't offered", async () => {
    await post(ON, await owner());
    sw.setCommandsHere(false);
    flags.setFlags({ prPoller: false });
    assert.equal((await post(OFF, await owner())).status, 200);
    assert.equal(row()!.onAt, null);
  });
});
