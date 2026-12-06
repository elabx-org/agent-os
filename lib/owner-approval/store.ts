/**
 * Phone approval, slice 1: the owner's enrolled iPhone keys, the mode
 * (off or on) and the challenges held for the phone (migration 88), with
 * every step written to the approval log. Pure database work: no flags,
 * no requests, so every rule can be tested alone. Server only.
 *
 * A challenge goes pending -> approved (a valid signature from an
 * enrolled, unrevoked key) -> spent (the same request repeated), once.
 * Denied and expired are final. Nothing here can approve without a
 * signature.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import type Database from "better-sqlite3";
import {
  APPROVAL_TTL_MS,
  bodyHash as hashBody,
  canonicalJson,
  challengeBytes,
  newChallenge,
  parseChallengeBytes,
  type ApprovalAsker,
  type ApprovalChallenge,
} from "./canonical";
import {
  cleanParam,
  isActionKind,
  renderAction,
  type TierAAction,
} from "./actions";
import { recordApproval, type ApprovalOutcome } from "./log";
import { phonePublicKey, verifyApproval, type VerifyFailure } from "./verify";
import { approvalWords } from "./words";

/** At most this many challenges wait for the phone at once */
export const PENDING_MAX = 10;
/** After approval, how long past its expiry the request may still be repeated */
export const SPEND_GRACE_MS = 30_000;
/** Finished challenges are deleted this long after they were made */
export const KEEP_MS = 24 * 60 * 60 * 1000;
export const DEVICE_NAME_MAX = 60;

/** What holds an approval key: the iPhone app or the AgentOS Mac app */
export type KeyPlatform = "iphone" | "mac";

/** "mac" only when it says so; anything else is the iPhone, as before */
export const cleanPlatform = (value: unknown): KeyPlatform =>
  value === "mac" ? "mac" : "iphone";

const HEX32 = /^[0-9a-f]{32}$/;

export const isChallengeId = (v: unknown): v is string =>
  typeof v === "string" && HEX32.test(v);
export const isKeyId = isChallengeId;

// ---------------------------------------------------------------------------
// Keys

export interface OwnerKey {
  id: string;
  /** X9.63 uncompressed point (65 bytes: 0x04, x, y), base64 */
  publicKey: string;
  deviceName: string;
  /** The iPhone app's key or the Mac app's (migration 92) */
  platform: KeyPlatform;
  /** A Mac key asked for over the link: the only machine that may use it there */
  machineId: string | null;
  /** Made by scripts/approval-test-sign.mjs, not a phone */
  test: boolean;
  /** The key whose signature let this one in; null: the owner's sign-in only */
  approvedBy: string | null;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

interface KeyRow {
  id: string;
  public_key: string;
  device_name: string;
  platform?: string | null;
  machine_id?: string | null;
  test: number;
  approved_by: string | null;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

const toKey = (r: KeyRow): OwnerKey => ({
  id: r.id,
  publicKey: r.public_key,
  deviceName: r.device_name,
  platform: cleanPlatform(r.platform),
  machineId: r.machine_id ?? null,
  test: r.test === 1,
  approvedBy: r.approved_by,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  revokedAt: r.revoked_at,
});

/**
 * The 65-byte X9.63 point of a P-256 public key given as base64 of that
 * point (what SecKeyCopyExternalRepresentation gives), base64 SPKI DER or
 * PEM; or why not
 */
export function rawPoint(
  input: unknown
): Buffer | "malformed_key" | "wrong_curve" {
  if (typeof input !== "string" || !input.trim() || input.length > 2048)
    return "malformed_key";
  const trimmed = input.trim();
  if (
    !trimmed.includes("-----BEGIN") &&
    !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)
  )
    return "malformed_key";
  const key = phonePublicKey(trimmed);
  if (typeof key === "string") return key;
  const jwk = key.export({ format: "jwk" });
  if (!jwk.x || !jwk.y) return "malformed_key";
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  if (x.length !== 32 || y.length !== 32) return "malformed_key";
  return Buffer.concat([Buffer.from([0x04]), x, y]);
}

/** A key's id: the first 16 bytes of SHA-256 of its 65-byte point, hex */
export const keyIdOf = (point: Uint8Array): string =>
  createHash("sha256").update(point).digest().subarray(0, 16).toString("hex");

export function listKeys(db: Database.Database): OwnerKey[] {
  return (
    db
      .prepare(`SELECT * FROM owner_keys ORDER BY created_at, id`)
      .all() as KeyRow[]
  ).map(toKey);
}

export function usableKeys(db: Database.Database): OwnerKey[] {
  return listKeys(db).filter((k) => k.revokedAt === null);
}

export function getKey(db: Database.Database, id: string): OwnerKey | null {
  if (!isKeyId(id)) return null;
  const row = db.prepare(`SELECT * FROM owner_keys WHERE id = ?`).get(id) as
    | KeyRow
    | undefined;
  return row ? toKey(row) : null;
}

export function cleanDeviceName(
  value: unknown,
  platform: KeyPlatform = "iphone"
): string {
  const name =
    typeof value === "string" ? cleanParam(value, DEVICE_NAME_MAX) : "";
  return name || (platform === "mac" ? "Mac" : "iPhone");
}

/**
 * Enrols a key and logs it. `approvedBy`: the key that signed for it, or
 * null when only the owner's sign-in let it in (the first key, or any
 * while the mode is off), which the log and Settings both say
 */
export function addKey(
  db: Database.Database,
  input: {
    point: Buffer;
    deviceName: string;
    /** Default: the iPhone */
    platform?: KeyPlatform;
    /** A Mac key added from its request over the link */
    machineId?: string | null;
    test: boolean;
    approvedBy: string | null;
    now: number;
    asker?: string | null;
  }
): OwnerKey | "duplicate" {
  const id = keyIdOf(input.point);
  const publicKey = input.point.toString("base64");
  const platform = cleanPlatform(input.platform);
  const deviceName = cleanDeviceName(input.deviceName, platform);
  return db.transaction((): OwnerKey | "duplicate" => {
    const existing = db
      .prepare(`SELECT id FROM owner_keys WHERE id = ? OR public_key = ?`)
      .get(id, publicKey);
    if (existing) return "duplicate";
    const first = usableKeys(db).length === 0;
    db.prepare(
      `INSERT INTO owner_keys (id, public_key, device_name, platform,
         machine_id, test, approved_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      publicKey,
      deviceName,
      platform,
      input.machineId ?? null,
      input.test ? 1 : 0,
      input.approvedBy,
      input.now
    );
    const action: TierAAction = {
      kind: "approval.enrol",
      params: { device: deviceName },
    };
    const how = input.approvedBy
      ? ""
      : first
        ? platform === "mac"
          ? " (first approver: added with your sign-in only)"
          : " (first phone: added with your sign-in only)"
        : " (added with your sign-in only)";
    recordApproval(db, {
      at: input.now,
      kind: "approval.enrol",
      summary: renderAction(action) + (input.test ? " (test key)" : "") + how,
      device: input.asker ?? null,
      outcome: "enrolled",
      keyId: id,
    });
    return getKey(db, id) as OwnerKey;
  })();
}

/** Revokes a key and logs it; null when there is no such usable key */
export function revokeKey(
  db: Database.Database,
  id: string,
  now: number,
  asker: string | null = null
): OwnerKey | null {
  if (!isKeyId(id)) return null;
  return db.transaction((): OwnerKey | null => {
    const changed = db
      .prepare(
        `UPDATE owner_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`
      )
      .run(now, id).changes;
    if (changed !== 1) return null;
    const key = getKey(db, id) as OwnerKey;
    recordApproval(db, {
      at: now,
      kind: "approval.revoke",
      summary: renderAction({
        kind: "approval.revoke",
        params: { device: key.deviceName },
      }),
      device: asker,
      outcome: "revoked",
      keyId: id,
    });
    return key;
  })();
}

// ---------------------------------------------------------------------------
// The mode

export type ApprovalMode = "off" | "on";

/** Off until it is turned on; the table allows only off and on */
export function getMode(db: Database.Database): ApprovalMode {
  const row = db
    .prepare(`SELECT mode FROM owner_approval_state WHERE id = 1`)
    .get() as { mode: string } | undefined;
  if (!row) return "off";
  return row.mode === "off" ? "off" : "on";
}

export function setMode(
  db: Database.Database,
  mode: ApprovalMode,
  now: number,
  by: { keyId: string | null; asker: string | null }
): void {
  if (mode !== "off" && mode !== "on") throw new TypeError("Unknown mode");
  db.transaction(() => {
    db.prepare(
      `INSERT INTO owner_approval_state (id, mode, changed_at) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET mode = excluded.mode,
         changed_at = excluded.changed_at`
    ).run(mode, now);
    const kind = mode === "on" ? "approval.on" : "approval.off";
    recordApproval(db, {
      at: now,
      kind,
      summary: renderAction({ kind, params: {} }),
      device: by.asker,
      outcome: "mode",
      keyId: by.keyId,
    });
  })();
}

// ---------------------------------------------------------------------------
// Challenges

export type ChallengeStatus =
  | "pending"
  | "approved"
  | "denied"
  | "expired"
  | "spent";

export interface StoredChallenge {
  challenge: ApprovalChallenge;
  /** The exact bytes signed */
  bytes: Buffer;
  words: [string, string];
  status: ChallengeStatus;
  keyId: string | null;
  decidedAt: number | null;
  spentAt: number | null;
}

interface ChallengeRow {
  id: string;
  kind: string;
  canonical: string;
  status: ChallengeStatus;
  key_id: string | null;
  created_at: number;
  expires_at: number;
  decided_at: number | null;
  spent_at: number | null;
}

function toStored(row: ChallengeRow): StoredChallenge | null {
  const bytes = Buffer.from(row.canonical, "utf8");
  const challenge = parseChallengeBytes(bytes);
  if (!challenge || challenge.id !== row.id) return null;
  return {
    challenge,
    bytes,
    words: approvalWords(bytes),
    status: row.status,
    keyId: row.key_id,
    decidedAt: row.decided_at,
    spentAt: row.spent_at,
  };
}

/** The plain words of a stored challenge */
export function summaryOf(c: ApprovalChallenge): string {
  return isActionKind(c.kind)
    ? renderAction({ kind: c.kind, params: c.params })
    : c.kind;
}

function log(
  db: Database.Database,
  c: ApprovalChallenge,
  outcome: ApprovalOutcome,
  at: number,
  extra: { device?: string | null; keyId?: string | null } = {}
): void {
  if (!isActionKind(c.kind)) return;
  recordApproval(db, {
    at,
    kind: c.kind,
    summary: summaryOf(c),
    device: extra.device ?? c.asker.deviceLabel,
    outcome,
    keyId: extra.keyId ?? null,
  });
}

export function readChallenge(
  db: Database.Database,
  id: unknown
): StoredChallenge | null {
  if (!isChallengeId(id)) return null;
  const row = db
    .prepare(`SELECT * FROM approval_challenges WHERE id = ?`)
    .get(id) as ChallengeRow | undefined;
  return row ? toStored(row) : null;
}

/**
 * Expires what waited too long (pending past its expiry, approved past the
 * grace to repeat it), logging each, and deletes finished challenges
 * older than KEEP_MS. Returns how many expired
 */
export function sweepChallenges(db: Database.Database, now: number): number {
  return db.transaction(() => {
    const stale = db
      .prepare(
        `SELECT * FROM approval_challenges
         WHERE (status = 'pending' AND expires_at <= ?)
            OR (status = 'approved' AND expires_at + ? <= ?)
         ORDER BY created_at`
      )
      .all(now, SPEND_GRACE_MS, now) as ChallengeRow[];
    const expire = db.prepare(
      `UPDATE approval_challenges SET status = 'expired', decided_at = ?
       WHERE id = ? AND status IN ('pending', 'approved')`
    );
    let n = 0;
    for (const row of stale) {
      if (expire.run(now, row.id).changes !== 1) continue;
      n++;
      const stored = toStored(row);
      if (stored) log(db, stored.challenge, "expired", now);
    }
    db.prepare(
      `DELETE FROM approval_challenges
       WHERE status IN ('denied', 'expired', 'spent') AND created_at < ?`
    ).run(now - KEEP_MS);
    return n;
  })();
}

/**
 * Holds one request for the phone: sweeps first, then refuses past
 * PENDING_MAX waiting at once. Logs "asked"
 */
export function createChallenge(
  db: Database.Database,
  input: {
    action: TierAAction;
    method: string;
    path: string;
    rawBody: string | Uint8Array | null;
    asker: ApprovalAsker;
    now: number;
  }
): StoredChallenge | "too_many" {
  sweepChallenges(db, input.now);
  return db.transaction((): StoredChallenge | "too_many" => {
    const waiting = db
      .prepare(
        `SELECT COUNT(*) AS n FROM approval_challenges
         WHERE status IN ('pending', 'approved')`
      )
      .get() as { n: number };
    if (waiting.n >= PENDING_MAX) return "too_many";
    const challenge = newChallenge({
      method: input.method,
      path: input.path,
      kind: input.action.kind,
      params: input.action.params,
      rawBody: input.rawBody,
      asker: input.asker,
      now: input.now,
    });
    const bytes = challengeBytes(challenge);
    db.prepare(
      `INSERT INTO approval_challenges (id, kind, canonical, status,
         created_at, expires_at) VALUES (?, ?, ?, 'pending', ?, ?)`
    ).run(
      challenge.id,
      challenge.kind,
      bytes.toString("utf8"),
      challenge.createdAt,
      challenge.expiresAt
    );
    log(db, challenge, "asked", input.now);
    return {
      challenge,
      bytes,
      words: approvalWords(bytes),
      status: "pending",
      keyId: null,
      decidedAt: null,
      spentAt: null,
    };
  })();
}

/** Waiting for the phone, or approved and not yet repeated; newest first */
export function openChallenges(
  db: Database.Database,
  now: number
): StoredChallenge[] {
  sweepChallenges(db, now);
  return (
    db
      .prepare(
        `SELECT * FROM approval_challenges
         WHERE status IN ('pending', 'approved') ORDER BY created_at DESC`
      )
      .all() as ChallengeRow[]
  )
    .map(toStored)
    .filter((c): c is StoredChallenge => !!c);
}

export type SignFailure =
  | "not_found"
  | "not_pending"
  | "unknown_key"
  | "revoked_key"
  | "malformed_signature"
  | VerifyFailure;

/**
 * The phone's answer: a DER ECDSA P-256 SHA-256 signature over the stored
 * bytes by an enrolled, unrevoked key. Approves the challenge once
 */
export function approveChallenge(
  db: Database.Database,
  input: { id: unknown; keyId: unknown; signature: unknown; now: number }
): { ok: true; key: OwnerKey } | { ok: false; reason: SignFailure } {
  sweepChallenges(db, input.now);
  const stored = readChallenge(db, input.id);
  if (!stored) return { ok: false, reason: "not_found" };
  const c = stored.challenge;
  if (stored.status !== "pending") {
    return {
      ok: false,
      reason: stored.status === "expired" ? "expired" : "not_pending",
    };
  }
  const key = typeof input.keyId === "string" ? getKey(db, input.keyId) : null;
  if (!key) return { ok: false, reason: "unknown_key" };
  if (key.revokedAt !== null) return { ok: false, reason: "revoked_key" };
  const signature = decodeSignature(input.signature);
  if (!signature) return { ok: false, reason: "malformed_signature" };
  const result = verifyApproval({
    bytes: stored.bytes,
    signature,
    publicKey: Buffer.from(key.publicKey, "base64"),
    now: input.now,
    isUsed: () => false,
  });
  if (!result.ok) {
    log(db, c, "refused", input.now, { device: key.deviceName, keyId: key.id });
    return { ok: false, reason: result.reason };
  }
  return db.transaction(
    (): { ok: true; key: OwnerKey } | { ok: false; reason: SignFailure } => {
      const changed = db
        .prepare(
          `UPDATE approval_challenges SET status = 'approved', key_id = ?,
             decided_at = ? WHERE id = ? AND status = 'pending'`
        )
        .run(key.id, input.now, c.id).changes;
      if (changed !== 1) return { ok: false, reason: "not_pending" };
      db.prepare(`UPDATE owner_keys SET last_used_at = ? WHERE id = ?`).run(
        input.now,
        key.id
      );
      log(db, c, "approved", input.now, {
        device: key.deviceName,
        keyId: key.id,
      });
      return { ok: true, key: getKey(db, key.id) as OwnerKey };
    }
  )();
}

/** Base64 (or base64url) of a DER signature, at most 72 bytes */
function decodeSignature(value: unknown): Buffer | null {
  if (typeof value !== "string" || value.length > 128) return null;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) return null;
  const buf = Buffer.from(
    value.replace(/-/g, "+").replace(/_/g, "/"),
    "base64"
  );
  return buf.length >= 8 && buf.length <= 72 ? buf : null;
}

/** The owner said no (on the page or the phone): pending or approved only */
export function denyChallenge(
  db: Database.Database,
  id: unknown,
  now: number,
  asker: string | null = null
): boolean {
  const stored = readChallenge(db, id);
  if (!stored) return false;
  const changed = db
    .prepare(
      `UPDATE approval_challenges SET status = 'denied', decided_at = ?
       WHERE id = ? AND status IN ('pending', 'approved')`
    )
    .run(now, stored.challenge.id).changes;
  if (changed !== 1) return false;
  log(db, stored.challenge, "denied", now, {
    device: asker ?? stored.challenge.asker.deviceLabel,
  });
  return true;
}

export type SpendFailure =
  | "not_found"
  | "not_approved"
  | "expired"
  | "revoked_key"
  | "mismatch";

function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * The repeated request: spends an approved challenge only when this
 * request is exactly the one approved (method, path with query, body hash,
 * kind and parameters), once, before expiry plus SPEND_GRACE_MS
 */
export function spendChallenge(
  db: Database.Database,
  input: {
    id: unknown;
    method: string;
    path: string;
    rawBody: string | Uint8Array | null;
    action: TierAAction;
    now: number;
  }
):
  | { ok: true; challenge: ApprovalChallenge; keyId: string | null }
  | { ok: false; reason: SpendFailure } {
  const stored = readChallenge(db, input.id);
  if (!stored) return { ok: false, reason: "not_found" };
  const c = stored.challenge;
  if (stored.status !== "approved")
    return {
      ok: false,
      reason: stored.status === "expired" ? "expired" : "not_approved",
    };
  if (input.now >= c.expiresAt + SPEND_GRACE_MS) {
    sweepChallenges(db, input.now);
    return { ok: false, reason: "expired" };
  }
  // The key that signed was removed since: its approvals go with it
  const signer = stored.keyId ? getKey(db, stored.keyId) : null;
  if (!signer || signer.revokedAt !== null)
    return { ok: false, reason: "revoked_key" };
  const same =
    sameHex(c.method, input.method.toUpperCase()) &&
    sameHex(c.path, input.path) &&
    sameHex(c.bodyHash, hashBody(input.rawBody)) &&
    sameHex(c.kind, input.action.kind) &&
    sameHex(canonicalJson(c.params), canonicalJson(input.action.params));
  if (!same) {
    log(db, c, "refused", input.now);
    return { ok: false, reason: "mismatch" };
  }
  const changed = db
    .prepare(
      `UPDATE approval_challenges SET status = 'spent', spent_at = ?
       WHERE id = ? AND status = 'approved'`
    )
    .run(input.now, c.id).changes;
  if (changed !== 1) return { ok: false, reason: "not_approved" };
  log(db, c, "spent", input.now, { keyId: stored.keyId });
  return { ok: true, challenge: c, keyId: stored.keyId };
}

/** What the page and the phone are sent about one challenge */
export interface ChallengeView {
  id: string;
  status: ChallengeStatus;
  kind: string;
  /** The words of actions.ts filled in; the phone renders its own */
  summary: string;
  words: [string, string];
  createdAt: number;
  expiresAt: number;
  /** Every field signed, as the phone rebuilds the bytes from them */
  challenge: ApprovalChallenge;
  /** The exact bytes to sign, base64 */
  bytes: string;
  keyId: string | null;
}

export function challengeView(stored: StoredChallenge): ChallengeView {
  const c = stored.challenge;
  return {
    id: c.id,
    status: stored.status,
    kind: c.kind,
    summary: summaryOf(c),
    words: stored.words,
    createdAt: c.createdAt,
    expiresAt: c.expiresAt,
    challenge: c,
    bytes: stored.bytes.toString("base64"),
    keyId: stored.keyId,
  };
}

export { APPROVAL_TTL_MS };
