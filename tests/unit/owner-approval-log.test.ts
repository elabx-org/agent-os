/**
 * Phone approval, slice 0: the log (lib/owner-approval/log.ts, migration
 * 84), the hook every owner guard passes through (requireUser ->
 * lib/owner-approval/note.ts) and the owner's read route. Log only: with
 * the flag off nothing is recorded, and no guard answers differently.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-approval-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
]) {
  delete process.env[key];
}

import { createSchema } from "../../lib/db/schema";
import { runMigrations } from "../../lib/db/migrations";
import {
  APPROVAL_LOG_MAX,
  DEVICE_MAX,
  SUMMARY_MAX,
  approvalCounts,
  latestApprovals,
  recordApproval,
} from "../../lib/owner-approval/log";

const HOST = "agent.example.com";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

function quietly<T>(fn: () => T): T {
  const log = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
  }
}

function memoryDb() {
  const db = new Database(":memory:");
  createSchema(db);
  quietly(() => runMigrations(db));
  return db;
}

async function owner(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: HOST,
    origin: `https://${HOST}`,
    "sec-fetch-site": "same-origin",
    "user-agent": IPHONE,
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}`,
  };
}
const agent = async () => ({ ...(await owner()), "x-agentos-origin": "agent" });
const script = async () => ({ host: "127.0.0.1:3011" });

function req(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: unknown
): Request {
  return new Request(`https://${HOST}${url}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function setLog(on: boolean) {
  const { setFlags } = await import("../../lib/flags");
  setFlags({ phoneApprovalLog: on });
}

async function rows() {
  const { getDb } = await import("../../lib/db");
  return latestApprovals(getDb(), 200);
}

async function clearLog() {
  const { getDb } = await import("../../lib/db");
  getDb().prepare("DELETE FROM approval_log").run();
}

/** Lets a clone's read finish */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("migrations 84 and 88 make approval_log, and running 84 twice changes nothing", () => {
  const db = memoryDb();
  const cols = db.prepare(`PRAGMA table_info(approval_log)`).all() as {
    name: string;
  }[];
  assert.deepEqual(
    cols.map((c) => c.name),
    ["id", "at", "kind", "summary", "device", "outcome", "key_id"]
  );
  recordApproval(db, {
    at: 1,
    kind: "sessions.killAll",
    summary: "Kill all sessions",
    device: null,
    outcome: "allowed",
  });
  db.prepare(`DELETE FROM _migrations WHERE id = 84`).run();
  quietly(() => runMigrations(db));
  assert.equal(latestApprovals(db).length, 1);
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO approval_log (at, kind, summary, outcome) VALUES (1, 'x', 'y', 'maybe')`
      )
      .run()
  );
});

test("the log keeps the newest 2,000 and bounds what it keeps", () => {
  const db = memoryDb();
  for (let i = 0; i < APPROVAL_LOG_MAX + 25; i++) {
    recordApproval(db, {
      at: 1000 + i,
      kind: i % 2 ? "session.delete" : "file.delete",
      summary: `Delete ${i}`,
      device: "Safari on iPhone",
      outcome: "allowed",
    });
  }
  const count = db.prepare(`SELECT COUNT(*) AS n FROM approval_log`).get() as {
    n: number;
  };
  assert.equal(count.n, APPROVAL_LOG_MAX);
  const newest = latestApprovals(db, 1)[0];
  assert.equal(newest.summary, `Delete ${APPROVAL_LOG_MAX + 24}`);
  const oldest = db
    .prepare(`SELECT summary FROM approval_log ORDER BY id LIMIT 1`)
    .get() as { summary: string };
  assert.equal(oldest.summary, "Delete 25");

  recordApproval(db, {
    at: 5000,
    kind: "session.delete",
    summary: "x".repeat(5000) + "\n‮end",
    device: "d".repeat(500),
    outcome: "refused",
  });
  const long = latestApprovals(db, 1)[0];
  assert.equal(Array.from(long.summary).length, SUMMARY_MAX);
  assert.equal(Array.from(long.device!).length, DEVICE_MAX);
  assert.doesNotMatch(long.summary, /[\n‮]/);
  assert.equal(long.outcome, "refused");

  assert.throws(
    () =>
      recordApproval(db, {
        at: 1,
        kind: "not.a.kind" as never,
        summary: "x",
        device: null,
        outcome: "allowed",
      }),
    TypeError
  );
  assert.throws(
    () =>
      recordApproval(db, {
        at: 1,
        kind: "file.delete",
        summary: "x",
        device: null,
        outcome: "maybe" as never,
      }),
    TypeError
  );
  // Counts since a time, most first
  const counts = approvalCounts(db, 1001 + APPROVAL_LOG_MAX);
  assert.deepEqual(
    counts.map((c) => c.kind),
    ["session.delete", "file.delete"]
  );
  assert.equal(counts[0].count, 13);
  assert.equal(latestApprovals(db, 100000).length, 200);
});

test("flag off: an owner-only Tier A change records nothing", async () => {
  await setLog(false);
  const { requireUser } = await import("../../lib/user-proof");
  assert.equal(
    requireUser(req("POST", "/api/tmux/kill-all", await owner())).ok,
    true
  );
  const patch = req("PATCH", "/api/machines/m_0123456789ab", await owner(), {
    agents: true,
  });
  assert.equal(requireUser(patch).ok, true);
  await settle();
  assert.deepEqual(await patch.json(), { agents: true });
  assert.deepEqual(await rows(), []);
});

test("flag on: path-only kinds are recorded with the guard's answer", async () => {
  await setLog(true);
  await clearLog();
  const { requireUser } = await import("../../lib/user-proof");
  assert.equal(
    requireUser(req("POST", "/api/tmux/kill-all", await owner())).ok,
    true
  );
  assert.equal(
    requireUser(req("POST", "/api/tmux/kill-all", await agent())).ok,
    false
  );
  assert.equal(
    requireUser(req("POST", "/api/tmux/kill-all", await script())).ok,
    false
  );
  // Not Tier A, and reads: nothing
  requireUser(req("POST", "/api/sessions/s1/prompt", await owner(), {}));
  requireUser(req("GET", "/api/tmux/kill-all", await owner()));
  const got = (await rows()).reverse();
  assert.deepEqual(
    got.map((r) => [r.kind, r.summary, r.outcome]),
    [
      ["sessions.killAll", "Kill all sessions", "allowed"],
      ["sessions.killAll", "Kill all sessions", "refused"],
      ["sessions.killAll", "Kill all sessions", "refused"],
    ]
  );
  assert.equal(got[0].device, "Safari on iPhone");
  assert.equal(got[2].device, "Unknown device");
});

test("flag on: a body read after the guard comes from a clone, the route still reads it", async () => {
  await setLog(true);
  await clearLog();
  const { requireUser } = await import("../../lib/user-proof");
  const patch = req("PATCH", "/api/machines/m_0123456789ab", await owner(), {
    agents: true,
    commands: false,
  });
  assert.equal(requireUser(patch).ok, true);
  // The route reads its body as ever
  assert.deepEqual(await patch.json(), { agents: true, commands: false });
  await settle();
  // Turning off is never recorded
  const off = req("PATCH", "/api/machines/m_0123456789ab", await owner(), {
    agents: false,
  });
  requireUser(off);
  await off.json();
  // A body too big for the clone, or not JSON: not read, the route unharmed
  const big = new Request(`https://${HOST}/api/machines/m_0123456789ab`, {
    method: "PATCH",
    headers: { "content-type": "text/plain", ...(await owner()) },
    body: JSON.stringify({ agents: true, pad: "x".repeat(10) }),
  });
  requireUser(big);
  assert.match(await big.text(), /agents/);
  await settle();
  assert.deepEqual(
    (await rows()).map((r) => r.summary),
    ["Let chats here use m_0123456789ab"]
  );
});

test("flag on: a route that parsed its body first records through noteOwnerAction", async () => {
  await setLog(true);
  await clearLog();
  const { PUT } = await import("../../app/api/preferences/route");
  const { getFlags } = await import("../../lib/flags");
  const value = { ...getFlags(), todos: true };
  const res = await PUT(
    req("PUT", "/api/preferences", await owner(), { key: "flags", value })
  );
  assert.equal(res.status, 200);
  // An agent asking is refused as before, and noted as refused
  const refused = await PUT(
    req("PUT", "/api/preferences", await agent(), {
      key: "flags",
      value: { ...getFlags(), pullRequests: true },
    })
  );
  assert.equal(refused.status, 403);
  // Turning one off: nothing
  await PUT(
    req("PUT", "/api/preferences", await owner(), {
      key: "flags",
      value: { ...getFlags(), todos: false },
    })
  );
  assert.deepEqual(
    (await rows()).reverse().map((r) => [r.summary, r.outcome]),
    [
      ["Turn on “To-dos” in Labs", "allowed"],
      ["Turn on “Pull requests” in Labs", "refused"],
    ]
  );
});

test("the guard's answer is the same with the log on or off", async () => {
  const { requireUser } = await import("../../lib/user-proof");
  const callers = [await owner(), await agent(), await script(), {}];
  const routes: [string, string, unknown][] = [
    ["POST", "/api/tmux/kill-all", undefined],
    ["PATCH", "/api/machines/m_0123456789ab", { agents: true }],
    ["PUT", "/api/preferences", { key: "flags", value: { queue: true } }],
    ["DELETE", "/api/sessions/s1", undefined],
    ["POST", "/api/sessions/s1/prompt", { text: "hi" }],
  ];
  const answers = async (on: boolean) => {
    await setLog(on);
    const out: unknown[] = [];
    for (const headers of callers)
      for (const [method, url, body] of routes)
        out.push(requireUser(req(method, url, headers, body)));
    return out;
  };
  const off = await answers(false);
  const on = await answers(true);
  assert.deepEqual(on, off);
  await settle();
});

test("GET /api/approvals/log: owner's page only, 404 with the flag off", async () => {
  const { GET } = await import("../../app/api/approvals/log/route");
  const read = async (headers: Record<string, string>) =>
    GET(req("GET", "/api/approvals/log", headers));
  await setLog(false);
  assert.equal((await read(await owner())).status, 404);
  await setLog(true);
  await clearLog();
  const { requireUser } = await import("../../lib/user-proof");
  requireUser(req("POST", "/api/tmux/kill-all", await owner()));
  for (const headers of [
    await agent(),
    await script(),
    { ...(await owner()), "x-agentos-from-machine": "m_0123456789ab" },
    { ...(await owner()), "x-agentos-link-proof": "x" },
  ]) {
    const res = await read(headers);
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, "user_only");
  }
  const res = await read(await owner());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.deepEqual(
    body.rows.map((r: { summary: string }) => r.summary),
    ["Kill all sessions"]
  );
  assert.deepEqual(body.counts, [
    { kind: "sessions.killAll", count: 1, name: "All sessions killed" },
  ]);
});

test("full access from the spawning routes and a mode raise are noted", async () => {
  await setLog(true);
  await clearLog();
  const { grantFullAccess, requester } =
    await import("../../lib/permission-guard");
  const spawn = req("POST", "/api/sessions", await owner(), {});
  await spawn.json();
  const granted = grantFullAccess(spawn, requester(spawn), {
    targetSessionId: "new-1",
    action: "spawn",
    detail: "Full access",
  });
  assert.deepEqual(granted, { grant: true, refuse: null });
  // The mode route parses first, then asks requester, then notes
  const { noteOwnerAction } = await import("../../lib/owner-approval/note");
  const mode = req("POST", "/api/sessions/s1/permission-mode", await owner(), {
    mode: "bypassPermissions",
  });
  const body = await mode.json();
  requester(mode);
  noteOwnerAction(mode, body);
  noteOwnerAction(mode, body);
  // Never reached requireUser: nothing
  noteOwnerAction(
    req("POST", "/api/sessions/s2/permission-mode", await owner()),
    { mode: "bypassPermissions" }
  );
  assert.deepEqual(
    (await rows()).reverse().map((r) => r.summary),
    ["Give a new session full access", "Give s1 full access"]
  );
});
