import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-usage-"));
const root = path.join(tmp, "projects");
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.AGENTOS_USAGE_ROOT = root;
process.env.AGENTOS_DISABLE_PUSH = "1";
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;

const HOST = "agent.example.com";
const A = "0b9e6a52-1111-4aaa-8bbb-000000000001";
const B = "0b9e6a52-2222-4aaa-8bbb-000000000002";
const SECRET = "SECRET-PHRASE-do-not-store";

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
const script = () => ({ host: "127.0.0.1:3011" });
const fromMac = async () => ({
  ...(await owner()),
  "x-agentos-from-machine": "m_0123456789ab",
});

type Handler = (r: Request) => Promise<Response>;
let read: { GET: Handler };
let rescan: { POST: Handler };
let flags: typeof import("../../lib/flags");
let dbm: typeof import("../../lib/db");

function req(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: unknown
) {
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
const get = async (h: Record<string, string>, query = "?range=7d&tz=UTC") =>
  json(await read.GET(req(`/api/usage${query}`, "GET", h)));
const scan = async (h: Record<string, string>, body?: unknown) =>
  json(await rescan.POST(req("/api/usage/rescan", "POST", h, body)));

function line(
  at: number,
  chat: string,
  cwd: string,
  id: string,
  model: string,
  input: number,
  output: number
) {
  return JSON.stringify({
    type: "assistant",
    timestamp: new Date(at).toISOString(),
    sessionId: chat,
    cwd,
    message: {
      id,
      model,
      content: [{ type: "text", text: SECRET }],
      usage: { input_tokens: input, output_tokens: output },
    },
  });
}

/** Synthetic transcripts, written relative to now so the range holds them */
function writeTranscripts() {
  const now = Date.now();
  fs.mkdirSync(path.join(root, "-work-harbor"), { recursive: true });
  fs.mkdirSync(path.join(root, "-scratch"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "-work-harbor", `${A}.jsonl`),
    [
      JSON.stringify({
        type: "user",
        sessionId: A,
        message: { content: SECRET },
      }),
      line(
        now - 2 * 3600_000,
        A,
        "/work/harbor/app",
        "m1",
        "claude-opus-5-5",
        1000,
        100
      ),
      "{broken",
      line(
        now - 26 * 3600_000,
        A,
        "/work/harbor",
        "m2",
        "claude-opus-5-5",
        500,
        50
      ),
    ].join("\n") + "\n"
  );
  // A chat AgentOS started in another project, in a folder of its own
  fs.writeFileSync(
    path.join(root, "-scratch", `${B}.jsonl`),
    line(
      now - 3600_000,
      B,
      "/scratch/tmp",
      "m3",
      "claude-sonnet-4-6",
      200,
      20
    ) + "\n"
  );
}

before(async () => {
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    read = (await import("../../app/api/usage/route")) as never;
    rescan = (await import("../../app/api/usage/rescan/route")) as never;
  } finally {
    console.log = log;
  }
  const db = dbm.getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', '/work/harbor'), ('p2', 'Scratchpad', '/elsewhere')`
  ).run();
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, agent_type, claude_session_id)
     VALUES ('s2', 'Try things', 'claude-s2', '/scratch/tmp', 'p2', 'claude', ?)`
  ).run(B);
  writeTranscripts();
  flags.setFlags({ usage: true });
});

after(() => {
  try {
    flags.setFlags({ usage: false });
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("flag off: both routes are 404 for everyone and nothing is read", async () => {
  flags.setFlags({ usage: false });
  try {
    const o = await owner();
    for (const who of [o, agent(), script()]) {
      assert.equal((await get(who)).status, 404);
      assert.equal((await scan(who)).status, 404);
    }
    const n = dbm
      .getDb()
      .prepare(`SELECT COUNT(*) AS n FROM usage_files`)
      .get() as {
      n: number;
    };
    assert.equal(n.n, 0);
  } finally {
    flags.setFlags({ usage: true });
  }
});

test("who may read and who may scan", async () => {
  const o = await owner();
  assert.equal((await get(o)).status, 200);
  assert.equal((await get(agent())).status, 200);
  assert.equal((await get(script())).status, 403);
  assert.equal((await get(await fromMac())).status, 403);
  // A page without its proof is told so, to fetch a fresh one
  const stale = { ...o, cookie: "" };
  assert.deepEqual((await get(stale)).body, {
    error: "user_only",
    reason: "no_proof",
  });

  const byAgent = await scan(agent());
  assert.equal(byAgent.status, 403);
  assert.equal(byAgent.body.code, "owner_only");
  assert.equal((await scan(script())).status, 403);
  assert.equal((await scan(await fromMac())).status, 403);
  // Another site's page can't ask for a scan
  assert.equal(
    (
      await scan({
        ...o,
        origin: "https://evil.example",
        "sec-fetch-site": "cross-site",
      })
    ).status,
    403
  );
});

test("a scan reads the transcripts; the answer has totals, days, projects and the grid, and no text", async () => {
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched += 1;
    throw new Error("no network in this test");
  }) as typeof fetch;
  try {
    const o = await owner();
    const s = await scan(o);
    assert.equal(s.status, 200);
    assert.equal(s.body.pass.read, 2);
    assert.equal(s.body.pass.more, false);

    const { status, body } = await get(o);
    assert.equal(status, 200);
    assert.equal(body.range, "7d");
    assert.equal(body.timeZone, "UTC");
    assert.equal(body.totals.tokens, 1100 + 550 + 220);
    assert.equal(body.totals.chats, 2);
    assert.equal(body.days.length, 7);
    assert.equal(body.activity.days.length, 84);
    assert.equal(body.limits, null);
    assert.equal(body.scan.behind, false);
    assert.equal(typeof body.scan.lastPassAt, "number");
    assert.match(body.pricesAsOf, /^\d{4}-\d{2}-\d{2}$/);
    // Harbor by its folder; the other chat by the session AgentOS started
    assert.deepEqual(
      body.projects.map((p: any) => [p.name, p.projectId, p.chats]),
      [
        ["Harbor", "p1", 1],
        ["Scratchpad", "p2", 1],
      ]
    );
    // Today only: what was written within the day (UTC)
    const today = await get(o, "?range=today&tz=UTC");
    assert.equal(today.status, 200);
    assert.ok(today.body.hours.length >= 1);
    // Nothing asks Anthropic, and no chat text is stored or answered
    assert.equal(fetched, 0);
    assert.ok(!JSON.stringify(body).includes(SECRET));
    const db = dbm.getDb();
    const stored = JSON.stringify([
      db.prepare(`SELECT * FROM usage_hourly`).all(),
      db.prepare(`SELECT * FROM usage_files`).all(),
    ]);
    assert.ok(!stored.includes(SECRET));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a second scan adds nothing; a full rescan reads it all again to the same totals", async () => {
  const o = await owner();
  const before = (await get(o)).body.totals.tokens;
  const again = await scan(o);
  assert.equal(again.body.pass.read, 0);
  assert.equal((await get(o)).body.totals.tokens, before);
  const full = await scan(o, { full: true });
  assert.equal(full.status, 200);
  assert.equal(full.body.pass.read, 2);
  assert.equal((await get(o)).body.totals.tokens, before);
  assert.equal((await scan(o, { full: "yes" })).status, 400);
});

test("a bad range or time zone is refused", async () => {
  const o = await owner();
  assert.equal((await get(o, "?range=year")).status, 400);
  assert.equal((await get(o, "?range=7d&tz=Mars/Base")).status, 400);
  // No range: 7 days in the server's own time zone
  const plain = await get(o, "");
  assert.equal(plain.status, 200);
  assert.equal(plain.body.range, "7d");
});
