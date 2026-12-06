/**
 * Phone approval, the Mac as a second approver for the hub: a linked Mac's
 * own AgentOS relays its approval key's calls up the link
 * (app/api/link/inbox/approval/*). The signature is the proof; the link
 * only says which machine is asking, and every rule here is tied to that.
 *
 * - A Mac asks to be added: its public key and name are kept as a request,
 *   one per machine (a new one replaces it), never usable, gone after 24
 *   hours. Only the owner adds it, in Settings, through the same enrol gate
 *   as an iPhone (with ask-first on, an approver already added approves).
 * - Once added, the key belongs to that machine: it reads what waits and
 *   signs or denies with the same store functions as the iPhone, and only
 *   with its own key. It never reads the keys, the log or another key.
 *
 * Pure database work and a rate counter: no flags, no requests. Server only.
 */

import type Database from "better-sqlite3";
import {
  addKey,
  cleanDeviceName,
  getKey,
  isKeyId,
  keyIdOf,
  type OwnerKey,
} from "./store";

/** The link word: the hub has the inbox, the Mac relays to it */
export { CAP_APPROVE } from "../link/up-approval-rules";

/** A request waits this long for the owner */
export const MAC_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;

const MACHINE_ID = /^m_[0-9a-f]{12}$/;

export interface MacEnrolRequest {
  machineId: string;
  keyId: string;
  /** X9.63 point, base64 */
  publicKey: string;
  deviceName: string;
  createdAt: number;
  expiresAt: number;
}

interface RequestRow {
  machine_id: string;
  key_id: string;
  public_key: string;
  device_name: string;
  created_at: number;
  expires_at: number;
}

const toRequest = (r: RequestRow): MacEnrolRequest => ({
  machineId: r.machine_id,
  keyId: r.key_id,
  publicKey: r.public_key,
  deviceName: r.device_name,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});

/** Drops requests past their 24 hours */
export function sweepMacRequests(db: Database.Database, now: number): void {
  db.prepare(`DELETE FROM approval_mac_requests WHERE expires_at <= ?`).run(
    now
  );
}

/** Every request still waiting, oldest first */
export function macRequests(
  db: Database.Database,
  now: number
): MacEnrolRequest[] {
  sweepMacRequests(db, now);
  return (
    db
      .prepare(`SELECT * FROM approval_mac_requests ORDER BY created_at`)
      .all() as RequestRow[]
  ).map(toRequest);
}

export function macRequest(
  db: Database.Database,
  machineId: string,
  now: number
): MacEnrolRequest | null {
  if (!MACHINE_ID.test(machineId)) return null;
  sweepMacRequests(db, now);
  const row = db
    .prepare(`SELECT * FROM approval_mac_requests WHERE machine_id = ?`)
    .get(machineId) as RequestRow | undefined;
  return row ? toRequest(row) : null;
}

export type MacRequestResult =
  | { ok: true; request: MacEnrolRequest }
  /** This machine's key is already added (and usable) */
  | { ok: false; reason: "added"; key: OwnerKey }
  /** The key is already another device's, or was removed */
  | { ok: false; reason: "taken" | "removed" };

/**
 * A linked Mac asks to be added: kept as its one request (any older one is
 * replaced). Nothing is usable until the owner adds it
 */
export function requestMacEnrol(
  db: Database.Database,
  input: {
    machineId: string;
    point: Buffer;
    deviceName: unknown;
    now: number;
  }
): MacRequestResult {
  if (!MACHINE_ID.test(input.machineId)) throw new TypeError("machine id");
  const keyId = keyIdOf(input.point);
  const publicKey = input.point.toString("base64");
  const deviceName = cleanDeviceName(input.deviceName, "mac");
  return db.transaction((): MacRequestResult => {
    const existing = getKey(db, keyId);
    if (existing) {
      if (existing.platform !== "mac" || existing.machineId !== input.machineId)
        return { ok: false, reason: "taken" };
      return existing.revokedAt === null
        ? { ok: false, reason: "added", key: existing }
        : { ok: false, reason: "removed" };
    }
    db.prepare(
      `INSERT INTO approval_mac_requests (machine_id, key_id, public_key,
         device_name, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(machine_id) DO UPDATE SET key_id = excluded.key_id,
         public_key = excluded.public_key,
         device_name = excluded.device_name,
         created_at = excluded.created_at, expires_at = excluded.expires_at`
    ).run(
      input.machineId,
      keyId,
      publicKey,
      deviceName,
      input.now,
      input.now + MAC_REQUEST_TTL_MS
    );
    return {
      ok: true,
      request: macRequest(db, input.machineId, input.now) as MacEnrolRequest,
    };
  })();
}

/** The owner's Dismiss: true when there was one */
export function dismissMacRequest(
  db: Database.Database,
  machineId: string
): boolean {
  return (
    db
      .prepare(`DELETE FROM approval_mac_requests WHERE machine_id = ?`)
      .run(machineId).changes === 1
  );
}

/**
 * The owner's Add, after the enrol gate let it through: the request for
 * exactly `keyId` becomes a usable Mac key of that machine, once
 */
export function addMacFromRequest(
  db: Database.Database,
  input: {
    machineId: string;
    keyId: string;
    approvedBy: string | null;
    now: number;
    asker?: string | null;
  }
): OwnerKey | "gone" | "duplicate" {
  return db.transaction((): OwnerKey | "gone" | "duplicate" => {
    const request = macRequest(db, input.machineId, input.now);
    if (!request || request.keyId !== input.keyId) return "gone";
    const key = addKey(db, {
      point: Buffer.from(request.publicKey, "base64"),
      deviceName: request.deviceName,
      platform: "mac",
      machineId: request.machineId,
      test: false,
      approvedBy: input.approvedBy,
      now: input.now,
      asker: input.asker ?? null,
    });
    dismissMacRequest(db, input.machineId);
    return key;
  })();
}

/**
 * The calling machine's own usable Mac key `keyId`, or null: another
 * device's key, a revoked one, a request, or nothing at all
 */
export function machineKey(
  db: Database.Database,
  machineId: string,
  keyId: unknown
): OwnerKey | null {
  if (typeof keyId !== "string" || !isKeyId(keyId)) return null;
  const key = getKey(db, keyId);
  return key &&
    key.platform === "mac" &&
    key.machineId === machineId &&
    key.revokedAt === null
    ? key
    : null;
}

export type MacEnrolState =
  | { state: "none" }
  | { state: "pending"; keyId: string; expiresAt: number }
  | { state: "added"; keyId: string; deviceName: string }
  | { state: "removed"; keyId: string };

/** Where this machine's key stands, for the Mac's window */
export function macEnrolState(
  db: Database.Database,
  machineId: string,
  keyId: unknown,
  now: number
): MacEnrolState {
  const request = macRequest(db, machineId, now);
  if (typeof keyId === "string" && isKeyId(keyId)) {
    const key = getKey(db, keyId);
    if (key && key.platform === "mac" && key.machineId === machineId)
      return key.revokedAt === null
        ? { state: "added", keyId, deviceName: key.deviceName }
        : { state: "removed", keyId };
    if (request?.keyId === keyId)
      return { state: "pending", keyId, expiresAt: request.expiresAt };
    return { state: "none" };
  }
  return request
    ? {
        state: "pending",
        keyId: request.keyId,
        expiresAt: request.expiresAt,
      }
    : { state: "none" };
}

/** "1cf5 8321 4f33": the first 12 hex digits in fours, as the Mac shows it */
export const shortKeyId = (keyId: string): string =>
  (keyId.slice(0, 12).match(/.{1,4}/g) ?? []).join(" ");

// ---------------------------------------------------------------------------
// How often a machine may call the approval inbox

export const MAC_CALLS_PER_MINUTE = 60;
export const MAC_ENROLS_PER_MINUTE = 5;

const shared = globalThis as typeof globalThis & {
  __agentosMacApprovalCalls?: Map<string, number[]>;
};

/**
 * Counts one call from this machine (`what`: any call, or an enrol);
 * false when it is over its limit, and then nothing was counted
 */
export function macCallAllowed(
  machineId: string,
  what: "call" | "enrol",
  now: number
): boolean {
  const map = (shared.__agentosMacApprovalCalls ??= new Map<
    string,
    number[]
  >());
  const key = `${machineId}|${what}`;
  const limit = what === "enrol" ? MAC_ENROLS_PER_MINUTE : MAC_CALLS_PER_MINUTE;
  const recent = (map.get(key) ?? []).filter((at) => at > now - 60_000);
  if (recent.length >= limit) {
    map.set(key, recent);
    return false;
  }
  recent.push(now);
  map.set(key, recent);
  return true;
}

/** For tests */
export function resetMacCalls(): void {
  shared.__agentosMacApprovalCalls?.clear();
}
