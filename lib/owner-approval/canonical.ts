/**
 * The exact bytes the owner's phone will sign for one Tier A change: a
 * fixed domain line, then canonical JSON (keys sorted at every level, no
 * whitespace, UTF-8, whole numbers only) of the challenge: the request's
 * method, path with query and body hash, the action's kind and template
 * parameters, who asked, a nonce, and when. The phone shows
 * the words of lib/owner-approval/actions.ts and signs these bytes; the
 * server rebuilds them and checks the signature (verify.ts).
 */

import { createHash, randomBytes } from "node:crypto";

export const APPROVAL_DOMAIN = "agentos-approval-v1\n";

/** How long the phone has to answer */
export const APPROVAL_TTL_MS = 120_000;

export interface ApprovalAsker {
  /** "iPhone, Safari": lib/devices.ts deviceLabel */
  deviceLabel: string;
  /** The signed-in device (lib/devices.ts), null without sign-in */
  deviceId: string | null;
}

export interface ApprovalChallenge {
  /** 128 random bits, hex */
  id: string;
  /** Another 128 random bits, hex, only ever inside the signed bytes */
  nonce: string;
  /** The request's method, upper case */
  method: string;
  /** The request's path with its query, as the server received it */
  path: string;
  kind: string;
  params: Record<string, string | number>;
  /** SHA-256 of the request's raw body, hex */
  bodyHash: string;
  asker: ApprovalAsker;
  /** ms since the epoch */
  createdAt: number;
  expiresAt: number;
}

/**
 * Canonical JSON: object keys sorted by UTF-16 code unit at every level,
 * no whitespace, strings as JSON.stringify writes them, safe integers
 * only. Throws on anything else (floats, undefined, functions)
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return JSON.stringify(value);
    case "number":
      if (!Number.isSafeInteger(value))
        throw new TypeError("Only whole numbers are canonical");
      return String(value);
    case "object": {
      if (Array.isArray(value))
        return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null)
        throw new TypeError("Only plain objects are canonical");
      const o = value as Record<string, unknown>;
      const keys = Object.keys(o).sort();
      return `{${keys
        .map((key) => `${JSON.stringify(key)}:${canonicalJson(o[key])}`)
        .join(",")}}`;
    }
    default:
      throw new TypeError(`Not canonical: ${typeof value}`);
  }
}

/** The bytes signed: the domain line, then the challenge's canonical JSON */
export function challengeBytes(challenge: ApprovalChallenge): Buffer {
  return Buffer.from(APPROVAL_DOMAIN + canonicalJson(challenge), "utf8");
}

/** SHA-256 of a raw body, hex; no body hashes as the empty string */
export function bodyHash(raw: string | Uint8Array | null | undefined): string {
  const hash = createHash("sha256");
  if (typeof raw === "string") hash.update(raw, "utf8");
  else if (raw) hash.update(raw);
  return hash.digest("hex");
}

export function newChallengeId(): string {
  return randomBytes(16).toString("hex");
}

/** The longest path (with its query) a challenge carries */
export const PATH_MAX = 2048;

/** A challenge for one change, expiring APPROVAL_TTL_MS after `now` */
export function newChallenge(input: {
  method: string;
  path: string;
  kind: string;
  params: Record<string, string | number>;
  rawBody: string | Uint8Array | null;
  asker: ApprovalAsker;
  now: number;
  /** Tests only: a fixed id and nonce */
  id?: string;
  nonce?: string;
}): ApprovalChallenge {
  if (input.path.length > PATH_MAX || !input.path.startsWith("/"))
    throw new TypeError("Not a path");
  return {
    id: input.id ?? newChallengeId(),
    nonce: input.nonce ?? newChallengeId(),
    method: input.method.toUpperCase(),
    path: input.path,
    kind: input.kind,
    params: { ...input.params },
    bodyHash: bodyHash(input.rawBody),
    asker: {
      deviceLabel: input.asker.deviceLabel,
      deviceId: input.asker.deviceId,
    },
    createdAt: input.now,
    expiresAt: input.now + APPROVAL_TTL_MS,
  };
}

const HEX32 = /^[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** The challenge a phone signed, or null when the bytes aren't one exactly */
export function parseChallengeBytes(
  bytes: Uint8Array
): ApprovalChallenge | null {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const domain = Buffer.from(APPROVAL_DOMAIN, "utf8");
  if (
    buf.length <= domain.length ||
    !buf.subarray(0, domain.length).equals(domain)
  )
    return null;
  const json = buf.subarray(domain.length).toString("utf8");
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const c = value as Record<string, unknown>;
  const keys = Object.keys(c).sort().join(",");
  if (
    keys !==
    "asker,bodyHash,createdAt,expiresAt,id,kind,method,nonce,params,path"
  )
    return null;
  const asker = c.asker as Record<string, unknown> | null;
  if (
    typeof c.id !== "string" ||
    !HEX32.test(c.id) ||
    typeof c.nonce !== "string" ||
    !HEX32.test(c.nonce) ||
    typeof c.method !== "string" ||
    !/^[A-Z]{3,7}$/.test(c.method) ||
    typeof c.path !== "string" ||
    !c.path.startsWith("/") ||
    c.path.length > PATH_MAX ||
    typeof c.kind !== "string" ||
    typeof c.bodyHash !== "string" ||
    !HEX64.test(c.bodyHash) ||
    !Number.isSafeInteger(c.createdAt) ||
    !Number.isSafeInteger(c.expiresAt) ||
    !c.params ||
    typeof c.params !== "object" ||
    Array.isArray(c.params) ||
    Object.values(c.params).some(
      (v) => typeof v !== "string" && !Number.isSafeInteger(v)
    ) ||
    !asker ||
    typeof asker !== "object" ||
    Array.isArray(asker) ||
    Object.keys(asker).sort().join(",") !== "deviceId,deviceLabel" ||
    typeof asker.deviceLabel !== "string" ||
    (asker.deviceId !== null && typeof asker.deviceId !== "string")
  )
    return null;
  // Exactly canonical: the same value written again gives the same bytes
  let again: string;
  try {
    again = canonicalJson(value);
  } catch {
    return null;
  }
  if (again !== json) return null;
  return value as ApprovalChallenge;
}
