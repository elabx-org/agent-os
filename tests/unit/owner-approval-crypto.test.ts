/**
 * Phone approval's challenge (lib/owner-approval/canonical.ts), its two
 * words (words.ts) and the signature check (verify.ts), with P-256 keys
 * made here by node:crypto as the iPhone's Secure Enclave would.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  APPROVAL_DOMAIN,
  APPROVAL_TTL_MS,
  bodyHash,
  canonicalJson,
  challengeBytes,
  newChallenge,
  parseChallengeBytes,
  type ApprovalChallenge,
} from "../../lib/owner-approval/canonical";
import {
  ADJECTIVES,
  NOUNS,
  approvalWords,
} from "../../lib/owner-approval/words";
import {
  isDerSignature,
  phonePublicKey,
  verifyApproval,
} from "../../lib/owner-approval/verify";

const NOW = 1764806400000;

function golden(): ApprovalChallenge {
  return newChallenge({
    id: "00112233445566778899aabbccddeeff",
    nonce: "0f1e2d3c4b5a69788796a5b4c3d2e1f0",
    method: "post",
    path: "/api/pulls/merge",
    kind: "pull.merge",
    params: {
      repo: "elabx-org/agent-os",
      number: 286,
      note: "café “quoted” \\ \n",
    },
    rawBody: '{"repo":"elabx-org/agent-os","number":286}',
    asker: { deviceLabel: "iPhone, AgentOS app", deviceId: null },
    now: NOW,
  });
}

// The bytes a phone signs for golden(): pinned, so the server and the
// phone can never drift apart without a test saying so
const GOLDEN =
  'agentos-approval-v1\n{"asker":{"deviceId":null,"deviceLabel":"iPhone, AgentOS app"},"bodyHash":"a91e15b84246cdd77d0320c337190e96409fc162e2754ff1aab332f63bd75e11","createdAt":1764806400000,"expiresAt":1764806520000,"id":"00112233445566778899aabbccddeeff","kind":"pull.merge","method":"POST","nonce":"0f1e2d3c4b5a69788796a5b4c3d2e1f0","params":{"note":"café “quoted” \\\\ \\n","number":286,"repo":"elabx-org/agent-os"},"path":"/api/pulls/merge"}';
const GOLDEN_SHA256 =
  "8cf29b7a2d0bfba461f462780e1913e3621a45edb6fb93d7c14a9116314ae123";

test("canonical bytes: the golden vector", () => {
  const bytes = challengeBytes(golden());
  assert.equal(bytes.toString("utf8"), GOLDEN);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), GOLDEN_SHA256);
  assert.equal(
    golden().bodyHash,
    createHash("sha256")
      .update('{"repo":"elabx-org/agent-os","number":286}')
      .digest("hex")
  );
  assert.equal(golden().expiresAt - golden().createdAt, APPROVAL_TTL_MS);
  assert.ok(bytes.toString("utf8").startsWith(APPROVAL_DOMAIN));
});

test("canonical bytes: key order and object shape don't matter", () => {
  const a = golden();
  const b: ApprovalChallenge = {
    params: { repo: a.params.repo, note: a.params.note, number: 286 },
    path: a.path,
    nonce: a.nonce,
    method: a.method,
    kind: a.kind,
    id: a.id,
    expiresAt: a.expiresAt,
    createdAt: a.createdAt,
    bodyHash: a.bodyHash,
    asker: { deviceId: null, deviceLabel: a.asker.deviceLabel },
  };
  assert.deepEqual(challengeBytes(b), challengeBytes(a));
  assert.equal(
    canonicalJson({ b: [1, { d: true, c: null }], a: "x" }),
    '{"a":"x","b":[1,{"c":null,"d":true}]}'
  );
});

test("canonical JSON refuses what a phone couldn't write the same way", () => {
  for (const bad of [
    1.5,
    NaN,
    Infinity,
    2 ** 60,
    undefined,
    () => 1,
    new Date(0),
    Symbol("x"),
  ])
    assert.throws(() => canonicalJson({ v: bad }), TypeError, String(bad));
});

test("a fresh challenge: random 128-bit id, empty body hashed as empty", () => {
  const one = newChallenge({
    method: "POST",
    path: "/api/tmux/kill-all",
    kind: "sessions.killAll",
    params: {},
    rawBody: null,
    asker: { deviceLabel: "Mac, Safari", deviceId: "d1" },
    now: NOW,
  });
  const two = newChallenge({
    method: "POST",
    path: "/api/tmux/kill-all",
    kind: "sessions.killAll",
    params: {},
    rawBody: null,
    asker: { deviceLabel: "Mac, Safari", deviceId: "d1" },
    now: NOW,
  });
  assert.match(one.id, /^[0-9a-f]{32}$/);
  assert.match(one.nonce, /^[0-9a-f]{32}$/);
  assert.notEqual(one.id, two.id);
  assert.notEqual(one.nonce, two.nonce);
  assert.notEqual(one.id, one.nonce);
  assert.equal(one.bodyHash, bodyHash(""));
  assert.equal(bodyHash(new Uint8Array([97])), bodyHash("a"));
  assert.deepEqual(parseChallengeBytes(challengeBytes(one)), one);
});

test("parsing refuses other domains, extra fields and non-canonical bytes", () => {
  const bytes = challengeBytes(golden());
  const json = bytes.toString("utf8").slice(APPROVAL_DOMAIN.length);
  assert.equal(
    parseChallengeBytes(Buffer.from("agentos-approval-v2\n" + json)),
    null
  );
  assert.equal(parseChallengeBytes(Buffer.from(json)), null);
  // Same value, whitespace added
  assert.equal(
    parseChallengeBytes(
      Buffer.from(APPROVAL_DOMAIN + JSON.stringify(JSON.parse(json), null, 1))
    ),
    null
  );
  // A field more
  const extra = { ...golden(), extra: 1 };
  assert.equal(
    parseChallengeBytes(Buffer.from(APPROVAL_DOMAIN + canonicalJson(extra))),
    null
  );
  assert.equal(
    parseChallengeBytes(Buffer.from(APPROVAL_DOMAIN + "not json")),
    null
  );
  assert.equal(parseChallengeBytes(Buffer.from(APPROVAL_DOMAIN + "[]")), null);
});

test("words: 256 + 256 distinct plain words, the same pair every time", () => {
  assert.equal(ADJECTIVES.length, 256);
  assert.equal(NOUNS.length, 256);
  const all = [...ADJECTIVES, ...NOUNS];
  assert.equal(new Set(all).size, 512);
  for (const w of all) assert.match(w, /^[a-z]{2,9}$/, w);
  const bytes = challengeBytes(golden());
  assert.deepEqual(approvalWords(bytes), ["pure", "umbrella"]);
  assert.deepEqual(approvalWords(bytes), approvalWords(Buffer.from(bytes)));
  const digest = createHash("sha256").update(bytes).digest();
  assert.deepEqual(approvalWords(bytes), [
    ADJECTIVES[digest[0]],
    NOUNS[digest[1]],
  ]);
  // Another challenge, another pair (for this one)
  const other = challengeBytes({
    ...golden(),
    id: "ffeeddccbbaa99887766554433221100",
  });
  assert.notDeepEqual(approvalWords(other), approvalWords(bytes));
});

function p256() {
  return generateKeyPairSync("ec", { namedCurve: "prime256v1" });
}

function signed(c: ApprovalChallenge, privateKey = p256().privateKey) {
  const bytes = challengeBytes(c);
  return {
    bytes,
    signature: sign("sha256", bytes, { key: privateKey, dsaEncoding: "der" }),
  };
}

const never = () => false;

test("verify: a valid signature, with SPKI DER, PEM, base64 or a raw point", () => {
  const { publicKey, privateKey } = p256();
  const { bytes, signature } = signed(golden(), privateKey);
  const spki = publicKey.export({ format: "der", type: "spki" });
  const jwk = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, "base64url"),
    Buffer.from(jwk.y!, "base64url"),
  ]);
  for (const key of [
    spki,
    spki.toString("base64"),
    publicKey.export({ format: "pem", type: "spki" }).toString(),
    point,
    point.toString("base64"),
  ]) {
    const result = verifyApproval({
      bytes,
      signature,
      publicKey: key,
      now: NOW + 1000,
      isUsed: never,
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.challenge.id, golden().id);
  }
});

test("verify: tampered bytes, another key, a bad signature", () => {
  const { publicKey, privateKey } = p256();
  const spki = publicKey.export({ format: "der", type: "spki" });
  const { bytes, signature } = signed(golden(), privateKey);
  // Another change, re-encoded canonically
  const tampered = challengeBytes({
    ...golden(),
    params: { ...golden().params, number: 287 },
  });
  assert.deepEqual(
    verifyApproval({
      bytes: tampered,
      signature,
      publicKey: spki,
      now: NOW,
      isUsed: never,
    }),
    { ok: false, reason: "bad_signature" }
  );
  // Another phone's key
  const other = p256().publicKey.export({ format: "der", type: "spki" });
  assert.deepEqual(
    verifyApproval({
      bytes,
      signature,
      publicKey: other,
      now: NOW,
      isUsed: never,
    }),
    { ok: false, reason: "bad_signature" }
  );
  // One bit of the signature flipped inside r
  const flipped = Buffer.from(signature);
  flipped[10] ^= 1;
  const r = verifyApproval({
    bytes,
    signature: flipped,
    publicKey: spki,
    now: NOW,
    isUsed: never,
  });
  assert.equal(r.ok, false);
  // Malformed signatures: raw r||s (P1363), empty, garbage
  const raw = sign("sha256", bytes, {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  for (const sig of [
    raw,
    Buffer.alloc(0),
    Buffer.from("3006020101020101", "hex").subarray(0, 5),
    Buffer.alloc(72, 0x30),
  ])
    assert.deepEqual(
      verifyApproval({
        bytes,
        signature: sig,
        publicKey: spki,
        now: NOW,
        isUsed: never,
      }),
      { ok: false, reason: "malformed_signature" }
    );
  assert.equal(isDerSignature(signature), true);
  assert.equal(isDerSignature(raw), false);
});

test("verify: expired, from the future, already used, wrong domain", () => {
  const { publicKey, privateKey } = p256();
  const spki = publicKey.export({ format: "der", type: "spki" });
  const { bytes, signature } = signed(golden(), privateKey);
  const at = (now: number) =>
    verifyApproval({ bytes, signature, publicKey: spki, now, isUsed: never });
  assert.equal(at(NOW + APPROVAL_TTL_MS - 1).ok, true);
  assert.deepEqual(at(NOW + APPROVAL_TTL_MS), { ok: false, reason: "expired" });
  assert.deepEqual(at(NOW + 3_600_000), { ok: false, reason: "expired" });
  assert.deepEqual(at(NOW - 60_000), { ok: false, reason: "expired" });
  const used = new Set([golden().id]);
  assert.deepEqual(
    verifyApproval({
      bytes,
      signature,
      publicKey: spki,
      now: NOW,
      isUsed: (id) => used.has(id),
    }),
    { ok: false, reason: "already_used" }
  );
  // A challenge that lives longer than two minutes is refused even signed
  const long = signed(
    { ...golden(), expiresAt: NOW + 10 * APPROVAL_TTL_MS },
    privateKey
  );
  assert.deepEqual(
    verifyApproval({ ...long, publicKey: spki, now: NOW, isUsed: never }),
    { ok: false, reason: "expired" }
  );
  // The same JSON signed without the domain line, or under another
  const json = bytes.subarray(APPROVAL_DOMAIN.length);
  const bare = sign("sha256", json, { key: privateKey, dsaEncoding: "der" });
  assert.deepEqual(
    verifyApproval({
      bytes: json,
      signature: bare,
      publicKey: spki,
      now: NOW,
      isUsed: never,
    }),
    { ok: false, reason: "wrong_domain" }
  );
  const v2 = Buffer.concat([Buffer.from("agentos-approval-v2\n"), json]);
  assert.deepEqual(
    verifyApproval({
      bytes: v2,
      signature: sign("sha256", v2, { key: privateKey, dsaEncoding: "der" }),
      publicKey: spki,
      now: NOW,
      isUsed: never,
    }),
    { ok: false, reason: "wrong_domain" }
  );
});

test("verify: keys on other curves or of other kinds, malformed keys", () => {
  const { bytes } = signed(golden());
  for (const curve of ["secp384r1", "secp256k1"]) {
    const { publicKey, privateKey } = generateKeyPairSync("ec", {
      namedCurve: curve,
    });
    const signature = sign("sha256", bytes, {
      key: privateKey,
      dsaEncoding: "der",
    });
    assert.deepEqual(
      verifyApproval({
        bytes,
        signature,
        publicKey: publicKey.export({ format: "der", type: "spki" }),
        now: NOW,
        isUsed: never,
      }),
      { ok: false, reason: "wrong_curve" },
      curve
    );
  }
  const ed = generateKeyPairSync("ed25519").publicKey.export({
    format: "der",
    type: "spki",
  });
  assert.equal(phonePublicKey(ed), "wrong_curve");
  for (const key of [
    Buffer.alloc(0),
    Buffer.alloc(65, 4),
    "not base64 !!",
    Buffer.from("hello"),
    "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----",
  ])
    assert.equal(phonePublicKey(key), "malformed_key");
  // A point not on the curve
  const off = Buffer.concat([
    Buffer.from([4]),
    Buffer.alloc(32, 1),
    Buffer.alloc(32, 2),
  ]);
  assert.equal(phonePublicKey(off), "malformed_key");
});

// The contract for the iOS app (the next slice): a P-256 key as
// SecKeyCopyExternalRepresentation gives it (65 bytes, X9.63 uncompressed,
// base64), and the DER signature SecKeyCreateSignature gives for
// .ecdsaSignatureMessageX962SHA256 over GOLDEN's bytes. Pinned: a phone
// that produces these is a phone the server takes
const VECTOR_KEY =
  "BKcS/VIH6SoOj2ARDRYdEbJuLxLMTdrmcDZEw+J5aIPqk1+QisPZsKaQFQP8VlH7HtjgIRnPoJP2CIY1b5cvcGg=";
const VECTOR_SIGNATURE =
  "MEUCIQC01M5jKh3dG9SnZVXBR6pzi2SmPXAXRGhkR0WjFDkWIwIgUfOJK9v7vCaQxokvHasyQ17feODUkTmnNHPuo/3hZ1g=";

test("the iOS contract vector verifies, and nothing near it does", () => {
  const bytes = Buffer.from(GOLDEN, "utf8");
  assert.equal(bytes.length, 444);
  const check = (signature: Buffer, b = bytes) =>
    verifyApproval({
      bytes: b,
      signature,
      publicKey: Buffer.from(VECTOR_KEY, "base64"),
      now: NOW + 1000,
      isUsed: never,
    });
  const sig = Buffer.from(VECTOR_SIGNATURE, "base64");
  assert.equal(check(sig).ok, true);
  const flipped = Buffer.from(bytes);
  flipped[flipped.length - 3] ^= 1;
  assert.equal(check(sig, flipped).ok, false);
  const bad = Buffer.from(sig);
  bad[bad.length - 1] ^= 1;
  assert.deepEqual(check(bad), { ok: false, reason: "bad_signature" });
  assert.equal(
    createHash("sha256")
      .update(Buffer.from(VECTOR_KEY, "base64"))
      .digest()
      .subarray(0, 16)
      .toString("hex"),
    "da16fcf0616c52fb6bce0d76bc0ee68e"
  );
});
