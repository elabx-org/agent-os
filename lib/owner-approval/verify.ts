/**
 * Checks the owner's phone signed exactly this challenge: ECDSA P-256 with
 * SHA-256 (the iPhone Secure Enclave's kind of key), the signature in
 * X9.62 DER, the key as SPKI (DER or PEM) or a raw X9.63 point. Refuses a
 * key on another curve, anything malformed, another domain, an expired
 * challenge and one already used. Nothing is stored here.
 */

import { createPublicKey, verify, type KeyObject } from "node:crypto";
import {
  APPROVAL_DOMAIN,
  APPROVAL_TTL_MS,
  parseChallengeBytes,
  type ApprovalChallenge,
} from "./canonical";

export type VerifyFailure =
  | "malformed_key"
  | "wrong_curve"
  | "malformed_signature"
  | "wrong_domain"
  | "malformed_challenge"
  | "bad_signature"
  | "expired"
  | "already_used";

export type VerifyResult =
  | { ok: true; challenge: ApprovalChallenge }
  | { ok: false; reason: VerifyFailure };

/** A little clock difference between the server and itself is allowed */
const SKEW_MS = 5_000;

const toBuffer = (v: Uint8Array) =>
  Buffer.from(v.buffer, v.byteOffset, v.byteLength);

const b64url = (v: Buffer) => v.toString("base64url");

/**
 * A P-256 public key, or why not. Bytes: a 65-byte uncompressed X9.63
 * point (0x04, x, y) or SPKI DER; a string: PEM, or base64 of either
 */
export function phonePublicKey(
  input: Uint8Array | string
): KeyObject | "malformed_key" | "wrong_curve" {
  let key: KeyObject;
  try {
    if (typeof input === "string" && input.includes("-----BEGIN")) {
      key = createPublicKey({ key: input, format: "pem" });
    } else {
      const raw =
        typeof input === "string"
          ? Buffer.from(input, "base64")
          : toBuffer(input);
      if (raw.length === 65 && raw[0] === 0x04) {
        key = createPublicKey({
          key: {
            kty: "EC",
            crv: "P-256",
            x: b64url(raw.subarray(1, 33)),
            y: b64url(raw.subarray(33)),
          },
          format: "jwk",
        });
      } else {
        key = createPublicKey({ key: raw, format: "der", type: "spki" });
      }
    }
  } catch {
    return "malformed_key";
  }
  if (key.type !== "public") return "malformed_key";
  if (
    key.asymmetricKeyType !== "ec" ||
    key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  )
    return "wrong_curve";
  return key;
}

/**
 * A strict X9.62 DER ECDSA signature for P-256: SEQUENCE of two positive
 * minimal INTEGERs of at most 33 bytes
 */
export function isDerSignature(sig: Uint8Array): boolean {
  const s = toBuffer(sig);
  if (s.length < 8 || s.length > 72 || s[0] !== 0x30) return false;
  if (s[1] !== s.length - 2) return false;
  let at = 2;
  for (let i = 0; i < 2; i++) {
    if (s[at] !== 0x02) return false;
    const len = s[at + 1];
    if (len < 1 || len > 33 || at + 2 + len > s.length) return false;
    const first = s[at + 2];
    // Negative, or a leading zero that isn't needed
    if (first & 0x80) return false;
    if (len > 1 && first === 0 && !(s[at + 3] & 0x80)) return false;
    at += 2 + len;
  }
  return at === s.length;
}

/**
 * Verifies `signature` over `bytes` (the challenge bytes as signed) with
 * the phone's key. `isUsed`: whether this challenge id was already
 * answered; the caller marks it used after an ok
 */
export function verifyApproval(input: {
  bytes: Uint8Array;
  signature: Uint8Array;
  publicKey: Uint8Array | string;
  now: number;
  isUsed: (id: string) => boolean;
}): VerifyResult {
  const key = phonePublicKey(input.publicKey);
  if (typeof key === "string") return { ok: false, reason: key };
  const domain = Buffer.from(APPROVAL_DOMAIN, "utf8");
  const bytes = toBuffer(input.bytes);
  if (!bytes.subarray(0, domain.length).equals(domain))
    return { ok: false, reason: "wrong_domain" };
  const challenge = parseChallengeBytes(bytes);
  if (!challenge) return { ok: false, reason: "malformed_challenge" };
  if (!isDerSignature(input.signature))
    return { ok: false, reason: "malformed_signature" };
  let good = false;
  try {
    good = verify(
      "sha256",
      bytes,
      { key, dsaEncoding: "der" },
      toBuffer(input.signature)
    );
  } catch {
    return { ok: false, reason: "malformed_signature" };
  }
  if (!good) return { ok: false, reason: "bad_signature" };
  if (
    challenge.expiresAt <= challenge.createdAt ||
    challenge.expiresAt - challenge.createdAt > APPROVAL_TTL_MS ||
    input.now >= challenge.expiresAt ||
    input.now < challenge.createdAt - SKEW_MS
  )
    return { ok: false, reason: "expired" };
  if (input.isUsed(challenge.id)) return { ok: false, reason: "already_used" };
  return { ok: true, challenge };
}
