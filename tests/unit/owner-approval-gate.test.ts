/**
 * Phone approval, slice 1: enrolled keys, the mode, challenges
 * (lib/owner-approval/store.ts), the gate every Tier A route goes through
 * (gate.ts ownerApproved) and the approval routes. Keys are P-256 made
 * here by node:crypto, as the iPhone's Secure Enclave makes them.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import Database from "better-sqlite3";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-approve-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
delete process.env.AGENTOS_APPROVAL_TEST_KEY;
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
import { latestApprovals, recordApproval } from "../../lib/owner-approval/log";
import {
  APPROVAL_DOMAIN,
  APPROVAL_TTL_MS,
  bodyHash,
  parseChallengeBytes,
} from "../../lib/owner-approval/canonical";
import { approvalWords } from "../../lib/owner-approval/words";
import {
  KEEP_MS,
  PENDING_MAX,
  SPEND_GRACE_MS,
  addKey,
  approveChallenge,
  cleanDeviceName,
  cleanPlatform,
  createChallenge,
  denyChallenge,
  getKey,
  getMode,
  keyIdOf,
  listKeys,
  rawPoint,
  readChallenge,
  revokeKey,
  setMode,
  spendChallenge,
  sweepChallenges,
  type OwnerKey,
  type StoredChallenge,
} from "../../lib/owner-approval/store";
import type { TierAAction } from "../../lib/owner-approval/actions";

const NOW = 1764806400000;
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

interface Phone {
  privateKey: KeyObject;
  point: Buffer;
  id: string;
}

function phone(): Phone {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const jwk = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, "base64url"),
    Buffer.from(jwk.y!, "base64url"),
  ]);
  return { privateKey, point, id: keyIdOf(point) };
}

const signOf = (p: Phone, bytes: Uint8Array) =>
  sign("sha256", bytes, { key: p.privateKey, dsaEncoding: "der" }).toString(
    "base64"
  );

function enrol(db: Database.Database, p: Phone, name = "Test iPhone") {
  const key = addKey(db, {
    point: p.point,
    deviceName: name,
    test: false,
    approvedBy: null,
    now: NOW,
  });
  assert.notEqual(key, "duplicate");
  return key;
}

const KILL: TierAAction = { kind: "sessions.killAll", params: {} };
const DEL_S1: TierAAction = {
  kind: "session.delete",
  params: { session: "s1" },
};

function ask(
  db: Database.Database,
  over: Partial<{
    action: TierAAction;
    method: string;
    path: string;
    rawBody: string | null;
    now: number;
  }> = {}
): StoredChallenge {
  const made = createChallenge(db, {
    action: over.action ?? DEL_S1,
    method: over.method ?? "DELETE",
    path: over.path ?? "/api/sessions/s1",
    rawBody: over.rawBody ?? null,
    asker: { deviceLabel: "iPhone, Safari", deviceId: null },
    now: over.now ?? NOW,
  });
  assert.notEqual(made, "too_many");
  return made as StoredChallenge;
}

function approve(
  db: Database.Database,
  p: Phone,
  c: StoredChallenge,
  at = NOW
) {
  return approveChallenge(db, {
    id: c.challenge.id,
    keyId: p.id,
    signature: signOf(p, c.bytes),
    now: at,
  });
}

const statusOf = (db: Database.Database, id: string) =>
  readChallenge(db, id)?.status;

const outcomes = (db: Database.Database) =>
  latestApprovals(db, 200)
    .reverse()
    .map((r) => r.outcome);

// ---------------------------------------------------------------------------
// The tables

test("migration 88: keys, challenges, the mode; the log keeps its rows", () => {
  const db = new Database(":memory:");
  createSchema(db);
  // Up to 87 first, with a slice 0 row, then 88
  quietly(() => runMigrations(db));
  const cols = (t: string) =>
    (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map(
      (c) => c.name
    );
  assert.deepEqual(cols("owner_keys"), [
    "id",
    "public_key",
    "device_name",
    "test",
    "approved_by",
    "created_at",
    "last_used_at",
    "revoked_at",
    // Migration 92
    "platform",
    "machine_id",
  ]);
  assert.deepEqual(cols("approval_mac_requests"), [
    "machine_id",
    "key_id",
    "public_key",
    "device_name",
    "created_at",
    "expires_at",
  ]);
  assert.ok(cols("approval_challenges").includes("canonical"));
  assert.deepEqual(cols("owner_approval_state"), ["id", "mode", "changed_at"]);
  for (const outcome of ["asked", "approved", "spent", "enrolled", "mode"])
    recordApproval(db, {
      at: 1,
      kind: "sessions.killAll",
      summary: "x",
      device: null,
      outcome: outcome as "asked",
    });
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO approval_challenges (id, kind, canonical, status,
           created_at, expires_at) VALUES ('a', 'k', 'c', 'maybe', 1, 2)`
      )
      .run()
  );
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO owner_approval_state (id, mode, changed_at) VALUES (1, 'sometimes', 1)`
      )
      .run()
  );
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO owner_approval_state (id, mode, changed_at) VALUES (2, 'on', 1)`
      )
      .run()
  );
});

test("migration 88 copies slice 0's log rows", () => {
  const db = new Database(":memory:");
  createSchema(db);
  quietly(() => runMigrations(db));
  recordApproval(db, {
    at: 5,
    kind: "file.delete",
    summary: "Delete file a",
    device: "Mac, Safari",
    outcome: "allowed",
  });
  // Run 88 again over a slice 0 table: the rows come across
  db.exec(`
    DROP TABLE approval_log;
    CREATE TABLE approval_log (id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL,
      device TEXT, outcome TEXT NOT NULL CHECK (outcome IN ('allowed', 'refused')));
    INSERT INTO approval_log (at, kind, summary, device, outcome)
      VALUES (5, 'file.delete', 'Delete file a', 'Mac, Safari', 'allowed');
    DELETE FROM _migrations WHERE id = 88;
    DROP TABLE owner_keys; DROP TABLE approval_challenges;
    DROP TABLE owner_approval_state;
  `);
  quietly(() => runMigrations(db));
  const rows = latestApprovals(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].summary, "Delete file a");
  assert.equal(rows[0].keyId, null);
});

// ---------------------------------------------------------------------------
// Keys

test("keys: the iPhone's 65-byte point, SPKI or PEM; anything else refused", () => {
  const p = phone();
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  assert.deepEqual(rawPoint(p.point.toString("base64")), p.point);
  const spki = publicKey.export({ format: "der", type: "spki" });
  const fromSpki = rawPoint(spki.toString("base64"));
  assert.ok(Buffer.isBuffer(fromSpki));
  assert.equal((fromSpki as Buffer).length, 65);
  assert.deepEqual(
    rawPoint(publicKey.export({ format: "pem", type: "spki" }).toString()),
    fromSpki
  );
  // Other curves and kinds
  for (const other of [
    generateKeyPairSync("ec", { namedCurve: "secp384r1" }).publicKey,
    generateKeyPairSync("ec", { namedCurve: "secp256k1" }).publicKey,
    generateKeyPairSync("ed25519").publicKey,
    generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey,
  ])
    assert.equal(
      rawPoint(
        other.export({ format: "der", type: "spki" }).toString("base64")
      ),
      "wrong_curve"
    );
  // Malformed: compressed, truncated, off the curve, not base64, not a string
  const compressed = Buffer.concat([
    Buffer.from([2 + (p.point[64] & 1)]),
    p.point.subarray(1, 33),
  ]);
  const offCurve = Buffer.from(p.point);
  offCurve[64] ^= 1;
  for (const bad of [
    compressed.toString("base64"),
    p.point.subarray(0, 64).toString("base64"),
    offCurve.toString("base64"),
    "not base64!",
    "",
    "A".repeat(4000),
    42,
    null,
  ])
    assert.equal(rawPoint(bad), "malformed_key", String(bad).slice(0, 20));
  // The id: SHA-256 of the point, its first 16 bytes
  assert.match(p.id, /^[0-9a-f]{32}$/);
  assert.equal(keyIdOf(p.point), p.id);
});

test("keys: the first is logged loudly, a duplicate refused, revoke once", () => {
  const db = memoryDb();
  const a = phone();
  const b = phone();
  enrol(db, a, "Elmer's iPhone");
  assert.equal(
    addKey(db, {
      point: a.point,
      deviceName: "again",
      test: false,
      approvedBy: null,
      now: NOW,
    }),
    "duplicate"
  );
  const second = addKey(db, {
    point: b.point,
    deviceName: "Spare‮ phone",
    test: true,
    approvedBy: a.id,
    now: NOW + 1,
  });
  assert.ok(second !== "duplicate");
  assert.equal(second.deviceName, "Spare phone");
  assert.equal(second.test, true);
  assert.equal(second.approvedBy, a.id);
  const log = latestApprovals(db, 10).reverse();
  assert.deepEqual(
    log.map((r) => [r.summary, r.outcome, r.keyId]),
    [
      [
        "Let Elmer's iPhone approve owner changes (first phone: added with your sign-in only)",
        "enrolled",
        a.id,
      ],
      ["Let Spare phone approve owner changes (test key)", "enrolled", b.id],
    ]
  );
  assert.ok(revokeKey(db, b.id, NOW + 2));
  assert.equal(revokeKey(db, b.id, NOW + 3), null);
  assert.equal(revokeKey(db, "nope", NOW + 3), null);
  assert.deepEqual(
    listKeys(db).map((k) => [k.id, k.revokedAt]),
    [
      [a.id, null],
      [b.id, NOW + 2],
    ]
  );
  assert.equal(latestApprovals(db, 1)[0].outcome, "revoked");
});

test("mode: off until set; every change logged", () => {
  const db = memoryDb();
  assert.equal(getMode(db), "off");
  setMode(db, "on", NOW, { keyId: null, asker: "Mac, Safari" });
  assert.equal(getMode(db), "on");
  setMode(db, "off", NOW + 1, { keyId: "0".repeat(32), asker: null });
  assert.equal(getMode(db), "off");
  assert.throws(() =>
    setMode(db, "maybe" as "on", NOW, { keyId: null, asker: null })
  );
  assert.deepEqual(
    latestApprovals(db, 2).map((r) => [r.summary, r.outcome, r.keyId]),
    [
      ["Stop asking your iPhone before owner changes", "mode", "0".repeat(32)],
      ["Ask your iPhone before owner changes", "mode", null],
    ]
  );
});

// ---------------------------------------------------------------------------
// Challenges

test("a challenge: bytes, words, approve once, spend once", () => {
  const db = memoryDb();
  const p = phone();
  enrol(db, p);
  const c = ask(db, { rawBody: "" });
  assert.match(c.challenge.id, /^[0-9a-f]{32}$/);
  assert.match(c.challenge.nonce, /^[0-9a-f]{32}$/);
  assert.equal(c.challenge.expiresAt - c.challenge.createdAt, APPROVAL_TTL_MS);
  assert.ok(c.bytes.toString("utf8").startsWith(APPROVAL_DOMAIN));
  assert.deepEqual(parseChallengeBytes(c.bytes), c.challenge);
  assert.deepEqual(c.words, approvalWords(c.bytes));
  assert.equal(c.challenge.method, "DELETE");
  assert.equal(c.challenge.path, "/api/sessions/s1");
  assert.equal(c.challenge.bodyHash, bodyHash(null));

  const ok = approve(db, p, c, NOW + 1000);
  assert.equal(ok.ok, true);
  assert.equal(statusOf(db, c.challenge.id), "approved");
  assert.deepEqual(approve(db, p, c, NOW + 1001), {
    ok: false,
    reason: "not_pending",
  });
  const spend = () =>
    spendChallenge(db, {
      id: c.challenge.id,
      method: "delete",
      path: "/api/sessions/s1",
      rawBody: null,
      action: DEL_S1,
      now: NOW + 2000,
    });
  const first = spend();
  assert.equal(first.ok, true);
  assert.equal(first.ok && first.keyId, p.id);
  assert.deepEqual(spend(), { ok: false, reason: "not_approved" });
  assert.equal(listKeys(db)[0].lastUsedAt, NOW + 1000);
  assert.deepEqual(outcomes(db), ["enrolled", "asked", "approved", "spent"]);
});

test("an approval for one request can't be spent on another", () => {
  const db = memoryDb();
  const p = phone();
  enrol(db, p);
  const body = '{"repo":"elabx-org/agent-os","number":286}';
  const merge: TierAAction = {
    kind: "pull.merge",
    params: { repo: "elabx-org/agent-os", number: 286 },
  };
  const c = ask(db, {
    action: merge,
    method: "POST",
    path: "/api/pulls/merge",
    rawBody: body,
  });
  assert.equal(approve(db, p, c).ok, true);
  const base = {
    id: c.challenge.id,
    method: "POST",
    path: "/api/pulls/merge",
    rawBody: body as string | null,
    action: merge,
    now: NOW + 1,
  };
  for (const [what, over] of [
    ["another body", { rawBody: '{"repo":"elabx-org/agent-os","number":287}' }],
    ["the same JSON spaced out", { rawBody: body.replace(",", ", ") }],
    ["no body", { rawBody: null }],
    ["another path", { path: "/api/pulls/approve" }],
    ["a query added", { path: "/api/pulls/merge?x=1" }],
    ["another method", { method: "PUT" }],
    [
      "another kind",
      { action: { kind: "pull.approve", params: merge.params } as TierAAction },
    ],
    [
      "other parameters",
      {
        action: {
          kind: "pull.merge",
          params: { repo: "elabx-org/agent-os", number: 287 },
        } as TierAAction,
      },
    ],
  ] as const) {
    assert.deepEqual(
      spendChallenge(db, { ...base, ...over }),
      { ok: false, reason: "mismatch" },
      what
    );
  }
  // A mismatch doesn't use it up: the right request still goes through
  assert.equal(spendChallenge(db, base).ok, true);
  assert.deepEqual(spendChallenge(db, base), {
    ok: false,
    reason: "not_approved",
  });
});

test("expiry: too late to sign, too late to repeat; the sweep logs it", () => {
  const db = memoryDb();
  const p = phone();
  enrol(db, p);
  const late = ask(db);
  assert.deepEqual(approve(db, p, late, late.challenge.expiresAt), {
    ok: false,
    reason: "expired",
  });
  assert.equal(statusOf(db, late.challenge.id), "expired");

  const slow = ask(db);
  assert.equal(approve(db, p, slow, slow.challenge.expiresAt - 1).ok, true);
  const spend = (now: number) =>
    spendChallenge(db, {
      id: slow.challenge.id,
      method: "DELETE",
      path: "/api/sessions/s1",
      rawBody: null,
      action: DEL_S1,
      now,
    });
  assert.deepEqual(spend(slow.challenge.expiresAt + SPEND_GRACE_MS), {
    ok: false,
    reason: "expired",
  });
  assert.equal(statusOf(db, slow.challenge.id), "expired");
  assert.deepEqual(spend(slow.challenge.expiresAt), {
    ok: false,
    reason: "expired",
  });
  assert.equal(
    outcomes(db).filter((o) => o === "expired").length,
    2,
    "each expiry logged once"
  );
});

test("revoked, unknown and wrong keys; signatures over other bytes", () => {
  const db = memoryDb();
  const a = phone();
  const b = phone();
  const stranger = phone();
  enrol(db, a);
  enrol(db, b, "Second");
  const c = ask(db);
  // Not enrolled
  assert.deepEqual(approve(db, stranger, c), {
    ok: false,
    reason: "unknown_key",
  });
  // b's signature, claimed as a's
  assert.deepEqual(
    approveChallenge(db, {
      id: c.challenge.id,
      keyId: a.id,
      signature: signOf(b, c.bytes),
      now: NOW,
    }),
    { ok: false, reason: "bad_signature" }
  );
  // a's key over another challenge's bytes
  const other = ask(db, {
    action: KILL,
    method: "POST",
    path: "/api/tmux/kill-all",
  });
  assert.deepEqual(
    approveChallenge(db, {
      id: c.challenge.id,
      keyId: a.id,
      signature: signOf(a, other.bytes),
      now: NOW,
    }),
    { ok: false, reason: "bad_signature" }
  );
  // Revoked
  revokeKey(db, b.id, NOW);
  assert.deepEqual(approve(db, b, c), { ok: false, reason: "revoked_key" });
  assert.equal(statusOf(db, c.challenge.id), "pending");
  assert.equal(approve(db, a, c).ok, true);
  // Failures were logged as refused, with the key
  assert.ok(
    latestApprovals(db, 50).some(
      (r) => r.outcome === "refused" && r.keyId === a.id
    )
  );
});

test("malformed signatures: P1363, bad DER, not base64, too long", () => {
  const db = memoryDb();
  const p = phone();
  enrol(db, p);
  const c = ask(db);
  const der = Buffer.from(signOf(p, c.bytes), "base64");
  const p1363 = sign("sha256", c.bytes, {
    key: p.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  const badLength = Buffer.from(der);
  badLength[1] += 1;
  const negative = Buffer.from(der);
  negative[4] |= 0x80;
  for (const signature of [
    p1363.toString("base64"),
    badLength.toString("base64"),
    "%%%",
    "A".repeat(200),
    "",
    123,
    null,
    Buffer.alloc(4).toString("base64"),
  ]) {
    const result = approveChallenge(db, {
      id: c.challenge.id,
      keyId: p.id,
      signature,
      now: NOW,
    });
    assert.equal(result.ok, false, String(signature));
    assert.equal(
      !result.ok && result.reason,
      "malformed_signature",
      String(signature)
    );
  }
  // Negative r: either malformed or a bad signature, never approved
  const neg = approveChallenge(db, {
    id: c.challenge.id,
    keyId: p.id,
    signature: negative.toString("base64"),
    now: NOW,
  });
  assert.equal(neg.ok, false);
  // base64url of the right DER is accepted
  assert.equal(
    approveChallenge(db, {
      id: c.challenge.id,
      keyId: p.id,
      signature: der.toString("base64url"),
      now: NOW,
    }).ok,
    true
  );
  // Ids that can't be one
  for (const id of ["", "x", "0".repeat(31), "G".repeat(32), null, 5])
    assert.deepEqual(
      approveChallenge(db, { id, keyId: p.id, signature: "AA==", now: NOW }),
      { ok: false, reason: "not_found" }
    );
});

test("an approval dies with the key that gave it", () => {
  const db = memoryDb();
  const a = phone();
  const b = phone();
  enrol(db, a);
  enrol(db, b, "Second");
  const c = ask(db);
  assert.equal(approve(db, b, c).ok, true);
  revokeKey(db, b.id, NOW + 1);
  assert.deepEqual(
    spendChallenge(db, {
      id: c.challenge.id,
      method: "DELETE",
      path: "/api/sessions/s1",
      rawBody: null,
      action: DEL_S1,
      now: NOW + 2,
    }),
    { ok: false, reason: "revoked_key" }
  );
});

test("deny: pending or approved only, and final", () => {
  const db = memoryDb();
  const p = phone();
  enrol(db, p);
  const c = ask(db);
  assert.equal(denyChallenge(db, c.challenge.id, NOW, "Mac, Safari"), true);
  assert.equal(denyChallenge(db, c.challenge.id, NOW), false);
  assert.deepEqual(approve(db, p, c), { ok: false, reason: "not_pending" });
  const d = ask(db);
  approve(db, p, d);
  assert.equal(denyChallenge(db, d.challenge.id, NOW), true);
  assert.deepEqual(
    spendChallenge(db, {
      id: d.challenge.id,
      method: "DELETE",
      path: "/api/sessions/s1",
      rawBody: null,
      action: DEL_S1,
      now: NOW,
    }),
    { ok: false, reason: "not_approved" }
  );
  assert.equal(denyChallenge(db, "f".repeat(32), NOW), false);
});

test("rate limit: at most PENDING_MAX waiting; the sweep frees room", () => {
  const db = memoryDb();
  for (let i = 0; i < PENDING_MAX; i++) ask(db, { now: NOW + i });
  assert.equal(
    createChallenge(db, {
      action: KILL,
      method: "POST",
      path: "/api/tmux/kill-all",
      rawBody: null,
      asker: { deviceLabel: "x", deviceId: null },
      now: NOW + 100,
    }),
    "too_many"
  );
  // The oldest expires first; one more fits then
  const later = NOW + APPROVAL_TTL_MS;
  const made = createChallenge(db, {
    action: KILL,
    method: "POST",
    path: "/api/tmux/kill-all",
    rawBody: null,
    asker: { deviceLabel: "x", deviceId: null },
    now: later,
  });
  assert.notEqual(made, "too_many");
  const statuses = db
    .prepare(
      `SELECT status, COUNT(*) AS n FROM approval_challenges GROUP BY status`
    )
    .all() as { status: string; n: number }[];
  assert.deepEqual(Object.fromEntries(statuses.map((s) => [s.status, s.n])), {
    expired: 1,
    pending: PENDING_MAX,
  });
});

test("sweeping: finished challenges are deleted after KEEP_MS", () => {
  const db = memoryDb();
  const c = ask(db);
  denyChallenge(db, c.challenge.id, NOW);
  const e = ask(db);
  assert.equal(sweepChallenges(db, e.challenge.expiresAt), 1);
  assert.equal(sweepChallenges(db, NOW + KEEP_MS - 1), 0);
  assert.ok(readChallenge(db, c.challenge.id));
  sweepChallenges(db, NOW + KEEP_MS + 1);
  assert.equal(readChallenge(db, c.challenge.id), null);
  assert.equal(readChallenge(db, e.challenge.id), null);
});

test("a stored challenge whose bytes were changed is not one", () => {
  const db = memoryDb();
  const p = phone();
  enrol(db, p);
  const c = ask(db);
  // No longer canonical, or no longer its own id: not a challenge
  db.prepare(
    `UPDATE approval_challenges SET canonical = replace(canonical, ',', ', ')`
  ).run();
  assert.equal(readChallenge(db, c.challenge.id), null);
  assert.deepEqual(approve(db, p, c), { ok: false, reason: "not_found" });
  const d = ask(db);
  db.prepare(
    `UPDATE approval_challenges SET canonical = replace(canonical, ?, ?)
     WHERE id = ?`
  ).run(d.challenge.id, "e".repeat(32), d.challenge.id);
  assert.equal(readChallenge(db, d.challenge.id), null);
});

// ---------------------------------------------------------------------------
// The gate and the routes, on the test database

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
const actor = async () => ({
  ...(await owner()),
  "x-agentos-actor": "claude-s1",
});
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
    body:
      body === undefined
        ? undefined
        : typeof body === "string"
          ? body
          : JSON.stringify(body),
  });
}

async function liveDb() {
  const { getDb } = await import("../../lib/db");
  return getDb();
}

async function setFlag(on: boolean) {
  const { setFlags } = await import("../../lib/flags");
  setFlags({ phoneApproval: on });
}

async function reset() {
  const db = await liveDb();
  db.exec(`DELETE FROM owner_keys; DELETE FROM approval_challenges;
    DELETE FROM owner_approval_state; DELETE FROM approval_log;`);
  return db;
}

/** A pretend Tier A route: counts its calls, acts on nothing */
async function fake() {
  const { ownerApproved } = await import("../../lib/owner-approval/gate");
  let calls = 0;
  const handler = ownerApproved(
    async (_request: Request, _ctx: { params: Promise<{ id: string }> }) => {
      calls++;
      return Response.json({ done: true });
    }
  );
  return {
    call: (r: Request) => handler(r, { params: Promise.resolve({ id: "x" }) }),
    calls: () => calls,
  };
}

const ctxOf = (id: string) => ({ params: Promise.resolve({ id }) });

test("gate: flag off or mode off, every Tier A request goes straight on", async () => {
  await reset();
  const f = await fake();
  await setFlag(false);
  const db = await liveDb();
  setMode(db, "on", NOW, { keyId: null, asker: null });
  enrol(db, phone());
  let res = await f.call(req("POST", "/api/tmux/kill-all", await owner()));
  assert.equal(res.status, 200);
  await setFlag(true);
  setMode(db, "off", NOW, { keyId: null, asker: null });
  res = await f.call(req("POST", "/api/tmux/kill-all", await owner()));
  assert.equal(res.status, 200);
  assert.equal(f.calls(), 2);
});

test("gate: mode on asks the phone; agents and strangers go on to be refused", async () => {
  const db = await reset();
  await setFlag(true);
  const f = await fake();
  setMode(db, "on", NOW, { keyId: null, asker: null });
  // No key: no way round it
  let res = await f.call(req("POST", "/api/tmux/kill-all", await owner()));
  assert.equal(res.status, 423);
  assert.equal((await res.json()).error, "approval_unavailable");
  enrol(db, phone());
  res = await f.call(req("POST", "/api/tmux/kill-all", await owner()));
  assert.equal(res.status, 428);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.equal(body.error, "approval_needed");
  assert.match(body.id, /^[0-9a-f]{32}$/);
  assert.equal(body.words.length, 2);
  assert.equal(body.summary, "Kill all sessions");
  assert.ok(body.expiresAt > Date.now());
  assert.equal(f.calls(), 0);
  // Reads, routes that aren't Tier A, a lowering: straight on
  for (const r of [
    req("GET", "/api/sessions/s1", await owner()),
    req("POST", "/api/sessions/s1/prompt", await owner(), { text: "hi" }),
    req("POST", "/api/devices", await owner(), { endOthers: false }),
  ])
    assert.equal((await f.call(r)).status, 200);
  // Agents, scripts without the page's headers, another site: the route's
  // own guard refuses them as before
  for (const headers of [
    await agent(),
    await actor(),
    await script(),
    { ...(await owner()), origin: "https://evil.example" },
  ])
    assert.equal(
      (await f.call(req("POST", "/api/tmux/kill-all", headers))).status,
      200
    );
  assert.equal(f.calls(), 7);
});

test("gate: the whole round, then the approval can't be used again", async () => {
  const db = await reset();
  await setFlag(true);
  const f = await fake();
  const p = phone();
  enrol(db, p);
  setMode(db, "on", NOW, { keyId: null, asker: null });
  const first = await f.call(req("DELETE", "/api/sessions/s1", await owner()));
  assert.equal(first.status, 428);
  const { id, words } = await first.json();

  // The phone reads it and signs the bytes it is given
  const one = await import("../../app/api/approvals/challenges/[id]/route");
  const view = await (
    await one.GET(
      req("GET", `/api/approvals/challenges/${id}`, await owner()),
      ctxOf(id)
    )
  ).json();
  assert.deepEqual(view.words, words);
  assert.equal(view.status, "pending");
  assert.equal(view.challenge.path, "/api/sessions/s1");
  assert.equal(view.summary, "Delete session s1");
  const bytes = Buffer.from(view.bytes, "base64");
  assert.deepEqual(parseChallengeBytes(bytes), view.challenge);

  // Repeating before the phone answers: refused
  let res = await f.call(
    req("DELETE", "/api/sessions/s1", {
      ...(await owner()),
      "x-agentos-approval": id,
    })
  );
  assert.equal(res.status, 403);
  assert.equal((await res.json()).reason, "not_approved");

  const signRoute =
    await import("../../app/api/approvals/challenges/[id]/sign/route");
  // An agent can't sign, even with a good signature
  res = await signRoute.POST(
    req("POST", `/api/approvals/challenges/${id}/sign`, await agent(), {
      keyId: p.id,
      signature: signOf(p, bytes),
    }),
    ctxOf(id)
  );
  assert.equal(res.status, 403);
  res = await signRoute.POST(
    req("POST", `/api/approvals/challenges/${id}/sign`, await owner(), {
      keyId: p.id,
      signature: signOf(p, bytes),
    }),
    ctxOf(id)
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { approved: true, keyId: p.id });

  // Spent on another session: refused, and not used up
  res = await f.call(
    req("DELETE", "/api/sessions/s2", {
      ...(await owner()),
      "x-agentos-approval": id,
    })
  );
  assert.equal(res.status, 403);
  assert.equal((await res.json()).reason, "mismatch");
  // The same request: acts once
  res = await f.call(
    req("DELETE", "/api/sessions/s1", {
      ...(await owner()),
      "x-agentos-approval": id,
    })
  );
  assert.equal(res.status, 200);
  assert.equal(f.calls(), 1);
  res = await f.call(
    req("DELETE", "/api/sessions/s1", {
      ...(await owner()),
      "x-agentos-approval": id,
    })
  );
  assert.equal(res.status, 403);
  assert.equal(f.calls(), 1);
  assert.deepEqual(
    latestApprovals(db, 50)
      .reverse()
      .map((r) => r.outcome)
      .filter((o) => o !== "enrolled" && o !== "mode"),
    ["asked", "approved", "refused", "spent"]
  );
  // Body binding through the gate: another body, another challenge needed
  const patch = await f.call(
    req("POST", "/api/pulls/merge", await owner(), {
      repo: "elabx-org/agent-os",
      number: 1,
    })
  );
  assert.equal(patch.status, 428);
});

test("gate: the rate limit answers 429", async () => {
  const db = await reset();
  await setFlag(true);
  const f = await fake();
  enrol(db, phone());
  setMode(db, "on", NOW, { keyId: null, asker: null });
  for (let i = 0; i < PENDING_MAX; i++)
    assert.equal(
      (await f.call(req("POST", "/api/tmux/kill-all", await owner()))).status,
      428
    );
  const res = await f.call(req("POST", "/api/tmux/kill-all", await owner()));
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error, "too_many_approvals");
});

test("routes: 404 with the flag off; agents refused from every one", async () => {
  await reset();
  const list = await import("../../app/api/approvals/challenges/route");
  const one = await import("../../app/api/approvals/challenges/[id]/route");
  const signR =
    await import("../../app/api/approvals/challenges/[id]/sign/route");
  const deny =
    await import("../../app/api/approvals/challenges/[id]/deny/route");
  const keys = await import("../../app/api/approvals/keys/route");
  const key = await import("../../app/api/approvals/keys/[id]/route");
  const mode = await import("../../app/api/approvals/mode/route");
  const id = "a".repeat(32);
  const calls = (h: Record<string, string>) => [
    () => list.GET(req("GET", "/api/approvals/challenges", h)),
    () => one.GET(req("GET", `/api/approvals/challenges/${id}`, h), ctxOf(id)),
    () =>
      signR.POST(
        req("POST", `/api/approvals/challenges/${id}/sign`, h, {
          keyId: id,
          signature: "AA==",
        }),
        ctxOf(id)
      ),
    () =>
      deny.POST(
        req("POST", `/api/approvals/challenges/${id}/deny`, h),
        ctxOf(id)
      ),
    () => keys.GET(req("GET", "/api/approvals/keys", h)),
    () =>
      keys.POST(
        req("POST", "/api/approvals/keys", h, {
          publicKey: phone().point.toString("base64"),
          deviceName: "x",
        })
      ),
    () => key.DELETE(req("DELETE", `/api/approvals/keys/${id}`, h), ctxOf(id)),
    () => mode.GET(req("GET", "/api/approvals/mode", h)),
    () => mode.PUT(req("PUT", "/api/approvals/mode", h, { mode: "on" })),
  ];
  await setFlag(false);
  for (const call of calls(await owner()))
    assert.equal((await call()).status, 404);
  await setFlag(true);
  for (const headers of [await agent(), await actor()])
    for (const call of calls(headers)) {
      const res = await call();
      assert.equal(res.status, 403);
      assert.equal((await res.json()).error, "user_only");
    }
  // Over the link too
  for (const call of calls({
    ...(await owner()),
    "x-agentos-from-machine": "m_0123456789ab",
  }))
    assert.equal((await call()).status, 403);
  assert.equal(listKeys(await liveDb()).length, 0);
});

test("enrol, mode and revoke: first key on sign-in, then the phone", async () => {
  const db = await reset();
  await setFlag(true);
  const keys = await import("../../app/api/approvals/keys/route");
  const keyRoute = await import("../../app/api/approvals/keys/[id]/route");
  const modeRoute = await import("../../app/api/approvals/mode/route");
  const signRoute =
    await import("../../app/api/approvals/challenges/[id]/sign/route");
  const a = phone();
  const b = phone();

  // Mode on needs a key first
  let res = await modeRoute.PUT(
    req("PUT", "/api/approvals/mode", await owner(), { mode: "on" })
  );
  assert.equal(res.status, 409);

  // The first key: the owner's ordinary proof, loudly logged
  res = await keys.POST(
    req("POST", "/api/approvals/keys", await owner(), {
      publicKey: a.point.toString("base64"),
      deviceName: "Elmer's iPhone",
    })
  );
  assert.equal(res.status, 201);
  const added = await res.json();
  assert.equal(added.first, true);
  assert.equal(added.key.id, a.id);
  assert.equal(added.key.approvedBy, null);
  assert.match(latestApprovals(db, 1)[0].summary, /first phone/);
  // Malformed and duplicate
  res = await keys.POST(
    req("POST", "/api/approvals/keys", await owner(), {
      publicKey: "AAAA",
      deviceName: "x",
    })
  );
  assert.equal(res.status, 400);
  res = await keys.POST(
    req("POST", "/api/approvals/keys", await owner(), {
      publicKey: a.point.toString("base64"),
      deviceName: "x",
    })
  );
  assert.equal(res.status, 409);
  // A test key needs the seam
  res = await keys.POST(
    req("POST", "/api/approvals/keys", await owner(), {
      publicKey: b.point.toString("base64"),
      deviceName: "Rig",
      test: true,
    })
  );
  assert.equal(res.status, 403);

  // Mode on: with a key, it needs the phone
  const approveVia = async (
    r: Request,
    p: Phone,
    call: (r: Request) => Promise<Response>
  ) => {
    const asked = await call(r.clone());
    assert.equal(asked.status, 428);
    const { id } = await asked.json();
    const stored = readChallenge(db, id)!;
    const signed = await signRoute.POST(
      req("POST", `/api/approvals/challenges/${id}/sign`, await owner(), {
        keyId: p.id,
        signature: signOf(p, stored.bytes),
      }),
      ctxOf(id)
    );
    assert.equal(signed.status, 200);
    const again = new Request(r.url, {
      method: r.method,
      headers: { ...Object.fromEntries(r.headers), "x-agentos-approval": id },
      body: r.method === "DELETE" ? undefined : await r.clone().text(),
    });
    return call(again);
  };
  const putMode = (r: Request) => modeRoute.PUT(r);
  res = await approveVia(
    req("PUT", "/api/approvals/mode", await owner(), { mode: "on" }),
    a,
    putMode
  );
  assert.equal(res.status, 200);
  assert.equal(getMode(db), "on");
  assert.equal(latestApprovals(db, 1)[0].keyId, a.id);

  // A second key now needs the phone; an ordinary request can't add it
  res = await keys.POST(
    req("POST", "/api/approvals/keys", await owner(), {
      publicKey: b.point.toString("base64"),
      deviceName: "Spare",
    })
  );
  assert.equal(res.status, 428);
  res = await approveVia(
    req("POST", "/api/approvals/keys", await owner(), {
      publicKey: b.point.toString("base64"),
      deviceName: "Spare",
    }),
    a,
    (r) => keys.POST(r)
  );
  assert.equal(res.status, 201);
  assert.equal((await res.json()).key.approvedBy, a.id);

  // Revoking needs the phone; b's own signature can revoke a
  const del = (r: Request) => keyRoute.DELETE(r, ctxOf(a.id));
  res = await del(req("DELETE", `/api/approvals/keys/${a.id}`, await owner()));
  assert.equal(res.status, 428);
  res = await approveVia(
    req("DELETE", `/api/approvals/keys/${a.id}`, await owner()),
    b,
    del
  );
  assert.equal(res.status, 200);
  // The last usable key can't go while the mode is on
  res = await keyRoute.DELETE(
    req("DELETE", `/api/approvals/keys/${b.id}`, await owner()),
    ctxOf(b.id)
  );
  assert.equal(res.status, 409);

  // Turning off: needs the phone too
  res = await modeRoute.PUT(
    req("PUT", "/api/approvals/mode", await owner(), { mode: "off" })
  );
  assert.equal(res.status, 428);
  res = await approveVia(
    req("PUT", "/api/approvals/mode", await owner(), { mode: "off" }),
    b,
    putMode
  );
  assert.equal(res.status, 200);
  assert.equal(getMode(db), "off");

  // Mode off: revoking b takes the ordinary proof (logged)
  res = await keyRoute.DELETE(
    req("DELETE", `/api/approvals/keys/${b.id}`, await owner()),
    ctxOf(b.id)
  );
  assert.equal(res.status, 200);
  assert.equal(latestApprovals(db, 1)[0].outcome, "revoked");
});

test("migration 92: keys gain a platform, every older key an iPhone", () => {
  const db = memoryDb();
  const a = phone();
  // A key as slice 1 wrote it, before the column
  db.prepare(
    `INSERT INTO owner_keys (id, public_key, device_name, created_at)
       VALUES (?, ?, 'Old iPhone', 1)`
  ).run(a.id, a.point.toString("base64"));
  assert.equal(getKey(db, a.id)?.platform, "iphone");
  assert.throws(() =>
    db.prepare(`UPDATE owner_keys SET platform = 'watch'`).run()
  );
  // Run again: nothing changes
  db.exec(`DELETE FROM _migrations WHERE id = 92`);
  quietly(() => runMigrations(db));
  assert.equal(getKey(db, a.id)?.platform, "iphone");
});

test("keys: a Mac's key says so, and is named Mac by default", () => {
  const db = memoryDb();
  const m = phone();
  const key = addKey(db, {
    point: m.point,
    deviceName: "",
    platform: "mac",
    test: false,
    approvedBy: null,
    now: NOW,
  });
  assert.notEqual(key, "duplicate");
  assert.equal((key as OwnerKey).platform, "mac");
  assert.equal((key as OwnerKey).deviceName, "Mac");
  assert.equal(cleanPlatform("mac"), "mac");
  for (const other of ["Mac", "iphone", "watch", 1, null, undefined])
    assert.equal(cleanPlatform(other), "iphone", String(other));
  assert.equal(cleanDeviceName(undefined), "iPhone");
});

test("the Mac as a second approver: enrolled with the iPhone's approval, then it approves", async () => {
  const db = await reset();
  await setFlag(true);
  const keys = await import("../../app/api/approvals/keys/route");
  const modeRoute = await import("../../app/api/approvals/mode/route");
  const signRoute =
    await import("../../app/api/approvals/challenges/[id]/sign/route");
  const iphone = phone();
  const mac = phone();

  let res = await keys.POST(
    req("POST", "/api/approvals/keys", await owner(), {
      publicKey: iphone.point.toString("base64"),
      deviceName: "Elmer's iPhone",
    })
  );
  assert.equal(res.status, 201);
  assert.equal((await res.json()).key.platform, "iphone");

  const signWith = async (p: Phone, id: string) => {
    const stored = readChallenge(db, id)!;
    return signRoute.POST(
      req("POST", `/api/approvals/challenges/${id}/sign`, await owner(), {
        keyId: p.id,
        signature: signOf(p, stored.bytes),
      }),
      ctxOf(id)
    );
  };

  // Ask first on: the iPhone approves turning it on
  let asked = await modeRoute.PUT(
    req("PUT", "/api/approvals/mode", await owner(), { mode: "on" })
  );
  assert.equal(asked.status, 428);
  let id = (await asked.json()).id as string;
  assert.equal((await signWith(iphone, id)).status, 200);
  res = await modeRoute.PUT(
    req(
      "PUT",
      "/api/approvals/mode",
      { ...(await owner()), "x-agentos-approval": id },
      { mode: "on" }
    )
  );
  assert.equal(res.status, 200);
  assert.equal(getMode(db), "on");

  // The Mac asks to be added: it waits for the iPhone, and what the iPhone
  // is shown names the Mac
  const body = JSON.stringify({
    deviceName: "Mac Studio",
    platform: "mac",
    publicKey: mac.point.toString("base64"),
  });
  const enrolReq = async (approval?: string) =>
    req(
      "POST",
      "/api/approvals/keys",
      {
        ...(await owner()),
        ...(approval ? { "x-agentos-approval": approval } : {}),
      },
      body
    );
  asked = await keys.POST(await enrolReq());
  assert.equal(asked.status, 428);
  const waiting = await asked.json();
  assert.equal(waiting.summary, "Let Mac Studio approve owner changes");
  id = waiting.id;
  // The Mac can't approve its own enrolment: it isn't a key yet
  assert.equal((await signWith(mac, id)).status, 403);
  assert.equal((await signWith(iphone, id)).status, 200);
  res = await keys.POST(await enrolReq(id));
  assert.equal(res.status, 201);
  const added = (await res.json()).key;
  assert.equal(added.platform, "mac");
  assert.equal(added.approvedBy, iphone.id);
  assert.deepEqual(
    listKeys(db).map((k) => [k.deviceName, k.platform]),
    [
      ["Elmer's iPhone", "iphone"],
      ["Mac Studio", "mac"],
    ]
  );

  // Now the Mac alone approves an owner change (the phone is lost)
  asked = await modeRoute.PUT(
    req("PUT", "/api/approvals/mode", await owner(), { mode: "off" })
  );
  assert.equal(asked.status, 428);
  id = (await asked.json()).id;
  assert.equal((await signWith(mac, id)).status, 200);
  res = await modeRoute.PUT(
    req(
      "PUT",
      "/api/approvals/mode",
      { ...(await owner()), "x-agentos-approval": id },
      { mode: "off" }
    )
  );
  assert.equal(res.status, 200);
  assert.equal(getMode(db), "off");
  assert.equal(latestApprovals(db, 1)[0].keyId, mac.id);
});

test("no bypass: mode on with no usable key refuses, even to turn it off", async () => {
  const db = await reset();
  await setFlag(true);
  const modeRoute = await import("../../app/api/approvals/mode/route");
  const keys = await import("../../app/api/approvals/keys/route");
  // As if the keys were revoked behind the server's back
  setMode(db, "on", NOW, { keyId: null, asker: null });
  let res = await modeRoute.PUT(
    req("PUT", "/api/approvals/mode", await owner(), { mode: "off" })
  );
  assert.equal(res.status, 423);
  // A "first" key can't be slipped in while the mode is on
  res = await keys.POST(
    req("POST", "/api/approvals/keys", await owner(), {
      publicKey: phone().point.toString("base64"),
      deviceName: "Mine now",
    })
  );
  assert.equal(res.status, 423);
  assert.equal(listKeys(db).length, 0);
  assert.equal(getMode(db), "on");
});

test("turning Labs' switch off while the mode is on needs the phone", async () => {
  const db = await reset();
  await setFlag(true);
  enrol(db, phone());
  setMode(db, "on", NOW, { keyId: null, asker: null });
  const prefs = await import("../../app/api/preferences/route");
  const { getFlags } = await import("../../lib/flags");
  const res = await prefs.PUT(
    req("PUT", "/api/preferences", await owner(), {
      key: "flags",
      value: { ...getFlags(), phoneApproval: false },
    })
  );
  assert.equal(res.status, 428);
  assert.equal(
    (await res.json()).summary,
    "Stop asking your iPhone before owner changes"
  );
  assert.equal(getFlags().phoneApproval, true);
});

test("deny and list through the routes", async () => {
  const db = await reset();
  await setFlag(true);
  const f = await fake();
  enrol(db, phone());
  setMode(db, "on", NOW, { keyId: null, asker: null });
  const asked = await f.call(req("POST", "/api/tmux/kill-all", await owner()));
  const { id } = await asked.json();
  const list = await import("../../app/api/approvals/challenges/route");
  let res = await list.GET(
    req("GET", "/api/approvals/challenges", await owner())
  );
  assert.equal(res.status, 200);
  assert.deepEqual(
    (await res.json()).challenges.map((c: { id: string }) => c.id),
    [id]
  );
  const deny =
    await import("../../app/api/approvals/challenges/[id]/deny/route");
  res = await deny.POST(
    req("POST", `/api/approvals/challenges/${id}/deny`, await owner()),
    ctxOf(id)
  );
  assert.equal(res.status, 200);
  res = await deny.POST(
    req("POST", `/api/approvals/challenges/${id}/deny`, await owner()),
    ctxOf(id)
  );
  assert.equal(res.status, 409);
  res = await list.GET(req("GET", "/api/approvals/challenges", await owner()));
  assert.deepEqual((await res.json()).challenges, []);
});

test("the test-key seam: AGENTOS_APPROVAL_TEST_KEY=1 only", async () => {
  await reset();
  await setFlag(true);
  const keys = await import("../../app/api/approvals/keys/route");
  const post = async () =>
    keys.POST(
      req("POST", "/api/approvals/keys", await owner(), {
        publicKey: phone().point.toString("base64"),
        deviceName: "Rig",
        test: true,
      })
    );
  assert.equal((await post()).status, 403);
  process.env.AGENTOS_APPROVAL_TEST_KEY = "1";
  try {
    const res = await post();
    assert.equal(res.status, 201);
    assert.equal((await res.json()).key.test, true);
  } finally {
    delete process.env.AGENTOS_APPROVAL_TEST_KEY;
  }
});

test("the page: a 428 opens the sheet, then the same request goes again with the id", async () => {
  const prompt = await import("../../lib/client/approval-prompt");
  const g = globalThis as { document?: unknown; fetch: typeof fetch };
  const realFetch = g.fetch;
  const hadDocument = "document" in g;
  g.document = {};
  const sent: { url: string; header: string | null; body: unknown }[] = [];
  g.fetch = (async (input: string, init?: RequestInit) => {
    sent.push({
      url: input,
      header: new Headers(init?.headers).get("x-agentos-approval"),
      body: init?.body,
    });
    return Response.json({ done: true });
  }) as typeof fetch;
  const ask = {
    error: "approval_needed",
    id: "b".repeat(32),
    words: ["pure", "umbrella"],
    expiresAt: Date.now() + 1000,
    kind: "sessions.killAll",
    summary: "Kill all sessions",
  };
  const needed = () => Response.json(ask, { status: 428 });
  const init = { method: "POST", body: '{"a":1}' };
  try {
    // No sheet on the page: the 428 comes back as it is
    let res = await prompt.approveOnPhone(needed(), "/api/tmux/kill-all", init);
    assert.equal(res.status, 428);
    prompt.approvalHostMounted(true);
    // Cancelled
    const shown = async () => {
      for (let i = 0; i < 50 && !prompt.approvalStore.ask; i++)
        await new Promise((r) => setTimeout(r, 2));
      return prompt.approvalStore.ask;
    };
    let answer = prompt.approveOnPhone(needed(), "/api/tmux/kill-all", init);
    assert.equal((await shown())?.summary, "Kill all sessions");
    prompt.finishAsk(null);
    assert.equal((await answer).status, 428);
    assert.equal(sent.length, 0);
    // Approved: repeated once, same body, with the header
    answer = prompt.approveOnPhone(needed(), "/api/tmux/kill-all", init);
    await shown();
    prompt.finishAsk(ask.id);
    res = await answer;
    assert.equal(res.status, 200);
    assert.deepEqual(sent, [
      { url: "/api/tmux/kill-all", header: ask.id, body: '{"a":1}' },
    ]);
    // Not an approval_needed body: untouched
    res = await prompt.approveOnPhone(
      Response.json({ error: "other" }, { status: 428 }),
      "/x",
      init
    );
    assert.equal(res.status, 428);
    assert.equal(sent.length, 1);
  } finally {
    prompt.approvalHostMounted(false);
    g.fetch = realFetch;
    if (!hadDocument) delete g.document;
  }
});

test("gate: a new challenge tells the owner's phone once, never before a key", async () => {
  const db = await reset();
  await setFlag(true);
  const f = await fake();
  const { readPushConfig, writePushConfig } =
    await import("../../lib/push/config");
  const { resetNoticeGap } = await import("../../lib/owner-approval/notice");
  const config = readPushConfig();
  config.ntfy = {
    enabled: true,
    server: "https://ntfy.test",
    topic: "t",
    token: "",
  };
  config.apns.enabled = false;
  writePushConfig(config);
  resetNoticeGap();
  const clicks: string[] = [];
  const realFetch = globalThis.fetch;
  // A fake ntfy: nothing leaves the machine
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    assert.ok(String(url).startsWith("https://ntfy.test/"));
    clicks.push((init.headers as Record<string, string>).Click);
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    setMode(db, "on", NOW, { keyId: null, asker: null });
    // No key: refused, and nobody to tell
    let res = await f.call(req("POST", "/api/tmux/kill-all", await owner()));
    assert.equal(res.status, 423);
    enrol(db, phone());
    res = await f.call(req("POST", "/api/tmux/kill-all", await owner()));
    assert.equal(res.status, 428);
    const { id } = await res.json();
    // A second ask straight after: no second notice (one per 5 s)
    res = await f.call(req("POST", "/api/tmux/kill-all", await owner()));
    assert.equal(res.status, 428);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(clicks, [`agentos://approve?id=${id}`]);
  } finally {
    globalThis.fetch = realFetch;
    config.ntfy.enabled = false;
    writePushConfig(config);
    resetNoticeGap();
  }
});
