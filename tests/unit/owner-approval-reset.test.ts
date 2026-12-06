/**
 * Phone approval's lost-phone reset (lib/owner-approval/reset.ts,
 * reset-notice.ts and app/api/approvals/reset/**): start, cancel and
 * complete, decided from stored times; each notice once, through a fake
 * ntfy (nothing leaves the machine); nothing granted before the end.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";
import Database from "better-sqlite3";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-reset-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.AGENTOS_DISABLE_TICKERS = "1";
delete process.env.AGENTOS_APPROVAL_TEST_KEY;
delete process.env.AGENTOS_APPROVAL_RESET_MS;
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
import { latestApprovals } from "../../lib/owner-approval/log";
import {
  RESET_MS,
  RESET_STARTS_MAX,
  cancelReset,
  claimResetNotice,
  completeDueReset,
  pendingReset,
  reminderTimes,
  resetDurationMs,
  spanWords,
  startReset,
} from "../../lib/owner-approval/reset";
import {
  addKey,
  getMode,
  setMode,
  usableKeys,
} from "../../lib/owner-approval/store";

const NOW = 1764806400000;
const HOUR = 60 * 60 * 1000;
const HOST = "agent.example.com";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

function quietly<T>(fn: () => T): T {
  const log = console.log;
  const error = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
    console.error = error;
  }
}

function memoryDb() {
  const db = new Database(":memory:");
  createSchema(db);
  quietly(() => runMigrations(db));
  return db;
}

function point(): Buffer {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, "base64url"),
    Buffer.from(jwk.y!, "base64url"),
  ]);
}

/** Two phones enrolled and ask-first on */
function armed(db: Database.Database) {
  // Added a moment apart, so they are listed (and removed) in this order
  for (const [i, name] of ["Phone A", "Phone B"].entries())
    addKey(db, {
      point: point(),
      deviceName: name,
      test: false,
      approvedBy: null,
      now: NOW - 1000 + i,
    });
  setMode(db, "on", NOW - 1000, { keyId: null, asker: null });
}

const resetRows = (db: Database.Database) =>
  latestApprovals(db, 200)
    .reverse()
    .filter((r) => r.outcome === "reset")
    .map((r) => r.summary);

// ---------------------------------------------------------------------------
// The rules, on a database of its own

test("migration 90: the resets table, one pending at most, 'reset' logs", () => {
  const db = memoryDb();
  const cols = (
    db.prepare(`PRAGMA table_info(approval_resets)`).all() as {
      name: string;
    }[]
  ).map((c) => c.name);
  for (const c of [
    "id",
    "started_at",
    "completes_at",
    "started_by",
    "state",
    "cancelled_by",
    "done_at",
    "notice_start_at",
    "notice_done_at",
  ])
    assert.ok(cols.includes(c), c);
  const insert = db.prepare(
    `INSERT INTO approval_resets (id, started_at, completes_at, state)
     VALUES (?, 1, 2, ?)`
  );
  insert.run("a", "pending");
  assert.throws(() => insert.run("b", "pending"));
  insert.run("c", "cancelled");
  assert.throws(() => insert.run("d", "maybe"));
  armed(db);
  db.exec(`DELETE FROM approval_resets`);
  assert.equal(startReset(db, { now: NOW }).ok, true);
  assert.deepEqual(resetRows(db), [
    "Start a phone approval reset: it completes in 24 hours",
  ]);
});

test("start: only with ask-first on, one at a time, logged with the device", () => {
  const db = memoryDb();
  let r = startReset(db, { now: NOW, asker: "Mac, Safari" });
  assert.deepEqual(r, { ok: false, reason: "mode_off" });
  armed(db);
  r = startReset(db, { now: NOW, asker: "Mac, Safari" });
  assert.ok(r.ok);
  assert.equal(r.reset.completesAt, NOW + RESET_MS);
  assert.equal(r.reset.startedBy, "Mac, Safari");
  assert.equal(r.reset.state, "pending");
  const again = startReset(db, { now: NOW + 1 });
  assert.equal(again.ok, false);
  assert.equal(!again.ok && again.reason, "pending");
  assert.equal(!again.ok && again.reset?.id, r.reset.id);
  const row = latestApprovals(db, 1)[0];
  assert.equal(row.outcome, "reset");
  assert.equal(row.device, "Mac, Safari");
});

test("nothing is granted early: ask-first and every phone stay until the end", () => {
  const db = memoryDb();
  armed(db);
  assert.ok(startReset(db, { now: NOW }).ok);
  for (const at of [NOW, NOW + HOUR, NOW + RESET_MS - 1]) {
    assert.equal(completeDueReset(db, at), null);
    assert.equal(getMode(db), "on");
    assert.equal(usableKeys(db).length, 2);
  }
  assert.ok(pendingReset(db));
});

test("complete: ask-first off, every phone removed, logged loudly, once", () => {
  const db = memoryDb();
  armed(db);
  const started = startReset(db, { now: NOW });
  assert.ok(started.ok);
  const done = completeDueReset(db, NOW + RESET_MS);
  assert.equal(done?.state, "done");
  assert.equal(done?.doneAt, NOW + RESET_MS);
  assert.equal(getMode(db), "off");
  assert.equal(usableKeys(db).length, 0);
  assert.equal(pendingReset(db), null);
  // Idempotent: a second pass, or a later one, changes nothing
  assert.equal(completeDueReset(db, NOW + RESET_MS), null);
  assert.equal(completeDueReset(db, NOW + 2 * RESET_MS), null);
  const rows = latestApprovals(db, 50).reverse();
  const tail = rows.slice(-4).map((r) => [r.outcome, r.summary]);
  assert.deepEqual(tail, [
    ["mode", "Stop asking your iPhone before owner changes"],
    ["revoked", "Stop Phone A approving owner changes"],
    ["revoked", "Stop Phone B approving owner changes"],
    [
      "reset",
      "Phone approval was reset: ask-first is off and every phone was removed",
    ],
  ]);
  for (const r of rows.slice(-4))
    assert.equal(r.device, "Phone approval reset");
  // The owner adds a new phone with the sign-in only, as at the start
  const key = addKey(db, {
    point: point(),
    deviceName: "New iPhone",
    test: false,
    approvedBy: null,
    now: NOW + RESET_MS + 1,
  });
  assert.notEqual(key, "duplicate");
});

test("down across the deadline: the first pass after it completes it", () => {
  const db = memoryDb();
  armed(db);
  assert.ok(startReset(db, { now: NOW }).ok);
  // Nothing ran for three days
  const done = completeDueReset(db, NOW + 3 * RESET_MS);
  assert.equal(done?.state, "done");
  assert.equal(getMode(db), "off");
  // The reminders it slept through are never sent; the end is, once
  const claims: string[] = [];
  for (let c = claimResetNotice(db, NOW + 3 * RESET_MS); c; ) {
    claims.push(c.stage);
    c = claimResetNotice(db, NOW + 3 * RESET_MS);
  }
  assert.deepEqual(claims, ["done"]);
});

test("cancel: from any device, logged, then a new one may start", () => {
  const db = memoryDb();
  armed(db);
  assert.equal(cancelReset(db, { now: NOW }), null);
  assert.ok(startReset(db, { now: NOW, asker: "Mac, Safari" }).ok);
  const cancelled = cancelReset(db, { now: NOW + HOUR, asker: "iPad" });
  assert.equal(cancelled?.state, "cancelled");
  assert.equal(cancelled?.cancelledBy, "iPad");
  assert.equal(cancelReset(db, { now: NOW + HOUR }), null);
  // Cancelled: the deadline passes and nothing happens
  assert.equal(completeDueReset(db, NOW + 2 * RESET_MS), null);
  assert.equal(getMode(db), "on");
  assert.equal(usableKeys(db).length, 2);
  assert.deepEqual(resetRows(db).slice(-1), [
    "Cancel the phone approval reset",
  ]);
  assert.ok(startReset(db, { now: NOW + 2 * HOUR }).ok);
});

test("at most 3 starts in 24 hours", () => {
  const db = memoryDb();
  armed(db);
  for (let i = 0; i < RESET_STARTS_MAX; i++) {
    assert.ok(startReset(db, { now: NOW + i * HOUR }).ok);
    assert.ok(cancelReset(db, { now: NOW + i * HOUR + 1 }));
  }
  const refused = startReset(db, { now: NOW + 5 * HOUR });
  assert.deepEqual(refused, { ok: false, reason: "too_many" });
  // The first start leaves the window 24 hours after it
  assert.ok(startReset(db, { now: NOW + 24 * HOUR + 1 }).ok);
});

test("notices: start, 12 hours left, 1 hour left, done: each exactly once", () => {
  const db = memoryDb();
  armed(db);
  assert.ok(startReset(db, { now: NOW }).ok);
  const at = (t: number) => {
    const out: string[] = [];
    for (let c = claimResetNotice(db, t); c; c = claimResetNotice(db, t))
      out.push(
        c.stage === "done" ? "done" : `${c.stage}:${spanWords(c.leftMs)}`
      );
    return out;
  };
  assert.deepEqual(at(NOW), ["start:24 hours"]);
  assert.deepEqual(at(NOW + HOUR), []);
  assert.deepEqual(at(NOW + 12 * HOUR - 1), []);
  assert.deepEqual(at(NOW + 12 * HOUR), ["half:12 hours"]);
  assert.deepEqual(at(NOW + 13 * HOUR), []);
  assert.deepEqual(at(NOW + 23 * HOUR), ["hour:1 hour"]);
  assert.deepEqual(at(NOW + 23 * HOUR + 1), []);
  assert.ok(completeDueReset(db, NOW + RESET_MS));
  assert.deepEqual(at(NOW + RESET_MS), ["done"]);
  assert.deepEqual(at(NOW + RESET_MS + HOUR), []);
});

test("notices: a reminder slept through is dropped for the latest one", () => {
  const db = memoryDb();
  armed(db);
  assert.ok(startReset(db, { now: NOW }).ok);
  assert.equal(claimResetNotice(db, NOW)?.stage, "start");
  // Down from 11 h to 23.5 h: only "1 hour left", not both
  const c = claimResetNotice(db, NOW + 23.5 * HOUR);
  assert.equal(c?.stage, "hour");
  assert.equal(claimResetNotice(db, NOW + 23.5 * HOUR), null);
});

test("the wait: 24 hours, shortened only with the test key seam too", () => {
  assert.equal(resetDurationMs({}), RESET_MS);
  assert.equal(
    resetDurationMs({ AGENTOS_APPROVAL_RESET_MS: "60000" }),
    RESET_MS
  );
  assert.equal(
    resetDurationMs({
      AGENTOS_APPROVAL_RESET_MS: "60000",
      AGENTOS_APPROVAL_TEST_KEY: "1",
    }),
    60_000
  );
  for (const bad of ["", "0", "999", "-5", "1e5", "abc", String(RESET_MS + 1)])
    assert.equal(
      resetDurationMs({
        AGENTOS_APPROVAL_RESET_MS: bad,
        AGENTOS_APPROVAL_TEST_KEY: "1",
      }),
      RESET_MS,
      bad
    );
  // Reminders keep their share of a short wait: halfway and the last 24th
  assert.deepEqual(
    reminderTimes({ startedAt: 0, completesAt: 240_000 }).map((r) => r.at),
    [120_000, 230_000]
  );
});

// ---------------------------------------------------------------------------
// The routes and the loop, on the test database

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

function req(method: string, url: string, headers: Record<string, string>) {
  return new Request(`https://${HOST}${url}`, { method, headers });
}

async function liveDb() {
  const { getDb } = await import("../../lib/db");
  return getDb();
}

async function setFlag(on: boolean) {
  const { setFlags } = await import("../../lib/flags");
  setFlags({ phoneApproval: on });
}

async function fresh() {
  const db = await liveDb();
  db.exec(`DELETE FROM owner_keys; DELETE FROM approval_challenges;
    DELETE FROM owner_approval_state; DELETE FROM approval_log;
    DELETE FROM approval_resets;`);
  return db;
}

interface Sent {
  title: string;
  body: string;
}

/** ntfy on (a fake server), Apple off; what was "sent" */
async function withFakeNtfy(
  fn: () => Promise<void>,
  setup: (config: { events: { approvalReset: boolean } }) => void = () => {}
): Promise<Sent[]> {
  const { readPushConfig, writePushConfig } =
    await import("../../lib/push/config");
  const config = readPushConfig();
  config.ntfy = {
    enabled: true,
    server: "https://ntfy.test",
    topic: "t",
    token: "",
  };
  config.apns.enabled = false;
  config.events.approvalReset = true;
  config.titleOnly = true;
  setup(config);
  writePushConfig(config);
  const sent: Sent[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    assert.ok(String(url).startsWith("https://ntfy.test/"), String(url));
    sent.push({
      title: (init.headers as Record<string, string>).Title,
      body: String(init.body),
    });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    config.ntfy.enabled = false;
    writePushConfig(config);
  }
  return sent;
}

test("routes: 404 with the flag off, and the loop does nothing", async () => {
  const db = await fresh();
  await setFlag(false);
  armed(db);
  const route = await import("../../app/api/approvals/reset/route");
  const cancel = await import("../../app/api/approvals/reset/cancel/route");
  assert.equal(
    (await route.GET(req("GET", "/api/approvals/reset", await owner()))).status,
    404
  );
  assert.equal(
    (await route.POST(req("POST", "/api/approvals/reset", await owner())))
      .status,
    404
  );
  assert.equal(
    (
      await cancel.POST(
        req("POST", "/api/approvals/reset/cancel", await owner())
      )
    ).status,
    404
  );
  // A reset made by hand, past its time: the flag off, it stays put
  assert.ok(startReset(db, { now: NOW }).ok);
  const { resetTick } = await import("../../lib/owner-approval/reset-notice");
  assert.deepEqual(await resetTick(NOW + 2 * RESET_MS, db), []);
  assert.ok(pendingReset(db));
  assert.equal(getMode(db), "on");
});

test("routes: chats and linked machines are refused, the owner may", async () => {
  const db = await fresh();
  await setFlag(true);
  armed(db);
  const route = await import("../../app/api/approvals/reset/route");
  const cancel = await import("../../app/api/approvals/reset/cancel/route");
  const base = await owner();
  const refusedHeaders: Record<string, string>[] = [
    { ...base, "x-agentos-origin": "agent" },
    { ...base, "x-agentos-actor": "claude-s1" },
    { host: "127.0.0.1:3011" },
    { ...base, origin: "https://evil.example" },
    { ...base, cookie: "" },
  ];
  for (const headers of refusedHeaders) {
    const res = await route.POST(req("POST", "/api/approvals/reset", headers));
    assert.equal(res.status, 403, JSON.stringify(headers));
  }
  assert.equal(pendingReset(db), null);
  for (const headers of [
    { ...base, "x-agentos-origin": "agent" },
    { ...base, "x-agentos-actor": "claude-s1" },
  ]) {
    assert.equal(
      (await route.GET(req("GET", "/api/approvals/reset", headers))).status,
      403
    );
  }
  let res = await route.POST(req("POST", "/api/approvals/reset", base));
  assert.equal(res.status, 201);
  const { reset } = await res.json();
  assert.equal(reset.completesAt - reset.startedAt, RESET_MS);
  assert.equal(reset.startedBy, "Safari on iPhone");
  // Chats can't cancel it either
  res = await cancel.POST(
    req("POST", "/api/approvals/reset/cancel", {
      ...base,
      "x-agentos-origin": "agent",
    })
  );
  assert.equal(res.status, 403);
  assert.ok(pendingReset(db));
  res = await route.GET(req("GET", "/api/approvals/reset", base));
  const view = await res.json();
  assert.equal(view.reset.id, reset.id);
  assert.equal(view.mode, "on");
  assert.ok(view.reset.leftMs > RESET_MS - 60_000);
  res = await route.POST(req("POST", "/api/approvals/reset", base));
  assert.equal(res.status, 409);
  res = await cancel.POST(req("POST", "/api/approvals/reset/cancel", base));
  assert.equal(res.status, 200);
  res = await cancel.POST(req("POST", "/api/approvals/reset/cancel", base));
  assert.equal(res.status, 409);
  await new Promise((r) => setTimeout(r, 20));
});

test("routes: ask-first off is 409, and the rate limit is 429", async () => {
  const db = await fresh();
  await setFlag(true);
  const route = await import("../../app/api/approvals/reset/route");
  const cancel = await import("../../app/api/approvals/reset/cancel/route");
  let res = await route.POST(
    req("POST", "/api/approvals/reset", await owner())
  );
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "Ask-first is off; nothing to reset");
  armed(db);
  for (let i = 0; i < RESET_STARTS_MAX; i++) {
    res = await route.POST(req("POST", "/api/approvals/reset", await owner()));
    assert.equal(res.status, 201);
    res = await cancel.POST(
      req("POST", "/api/approvals/reset/cancel", await owner())
    );
    assert.equal(res.status, 200);
  }
  res = await route.POST(req("POST", "/api/approvals/reset", await owner()));
  assert.equal(res.status, 429);
  await new Promise((r) => setTimeout(r, 20));
});

test("the gate stays shut while a reset waits", async () => {
  const db = await fresh();
  await setFlag(true);
  armed(db);
  // The approving phones are gone (as the owner would see it: no key)
  db.exec(`UPDATE owner_keys SET revoked_at = ${NOW}`);
  assert.ok(startReset(db, { now: Date.now() }).ok);
  const { ownerApproved } = await import("../../lib/owner-approval/gate");
  let calls = 0;
  const handler = ownerApproved(async () => {
    calls++;
    return Response.json({ done: true });
  });
  const res = await handler(req("POST", "/api/tmux/kill-all", await owner()));
  assert.equal(res.status, 423);
  const body = await res.json();
  assert.match(body.message, /start a reset in Settings/);
  assert.equal(calls, 0);
});

test("the loop: each notice once, title only, then the end", async () => {
  const db = await fresh();
  await setFlag(true);
  armed(db);
  const { resetTick } = await import("../../lib/owner-approval/reset-notice");
  const { TITLE_ONLY_BODY } = await import("../../lib/push/send");
  assert.ok(startReset(db, { now: NOW }).ok);
  const stages: string[] = [];
  const sent = await withFakeNtfy(async () => {
    for (const t of [
      NOW,
      NOW + 1000,
      NOW + 12 * HOUR,
      NOW + 12 * HOUR + 1,
      NOW + 23 * HOUR,
      NOW + 23 * HOUR + 1,
      NOW + RESET_MS,
      NOW + RESET_MS + 1,
    ])
      for (const s of await quietly(() => resetTick(t, db)))
        stages.push(s.stage);
  });
  assert.deepEqual(stages, ["start", "half", "hour", "done"]);
  assert.deepEqual(
    sent.map((s) => s.title),
    [
      "AgentOS: a phone approval reset was started. It completes in 24 hours. Cancel it if this wasn't you.",
      "AgentOS: a phone approval reset completes in 12 hours. Cancel it if this wasn't you.",
      "AgentOS: a phone approval reset completes in 1 hour. Cancel it if this wasn't you.",
      "AgentOS: phone approval was reset. Ask-first is off and every phone was removed.",
    ]
  );
  for (const s of sent) assert.equal(s.body, TITLE_ONLY_BODY);
  assert.equal(getMode(db), "off");
  assert.equal(usableKeys(db).length, 0);
});

test("the loop: its switch off, nothing is sent but the reset still completes", async () => {
  const db = await fresh();
  await setFlag(true);
  armed(db);
  const { resetTick } = await import("../../lib/owner-approval/reset-notice");
  assert.ok(startReset(db, { now: NOW }).ok);
  const sent = await withFakeNtfy(
    async () => {
      await quietly(() => resetTick(NOW, db));
      await quietly(() => resetTick(NOW + RESET_MS, db));
    },
    (config) => {
      config.events.approvalReset = false;
    }
  );
  assert.equal(sent.length, 0);
  assert.equal(getMode(db), "off");
});

test("a push.json from before the switch reads it as on", async () => {
  const { readPushConfig } = await import("../../lib/push/config");
  const file = path.join(tmp, "push.json");
  readPushConfig();
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  delete stored.events.approvalReset;
  fs.writeFileSync(file, JSON.stringify(stored));
  assert.equal(readPushConfig().events.approvalReset, true);
});
