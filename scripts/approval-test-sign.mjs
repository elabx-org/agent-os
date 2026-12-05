#!/usr/bin/env node
/**
 * Phone approval, test rig only: stands in for the owner's iPhone until
 * the iOS app can sign (the next slice). Makes a P-256 key with
 * node:crypto (a software key, not a Secure Enclave one), enrols it as a
 * test key, and signs a challenge exactly as the phone will.
 *
 * Runs only with AGENTOS_APPROVAL_TEST_KEY=1 in its own environment, and
 * the server takes the key only with the same variable set in its
 * environment. Never set it on a server you rely on.
 *
 *   AGENTOS_APPROVAL_TEST_KEY=1 node scripts/approval-test-sign.mjs \
 *     enrol   --base <url> --cookie '<cookies>' --key <file> [--name <device>]
 *     pending --base <url> --cookie '<cookies>'
 *     sign    --base <url> --cookie '<cookies>' --key <file> --id <challenge>
 *     deny    --base <url> --cookie '<cookies>' --id <challenge>
 *
 * --cookie: the browser's cookies for the server (its agentos_u proof
 * cookie, and the sign-in cookie when sign-in is set up). --key: where the
 * private key is kept (PKCS#8 PEM, 0600), made by enrol when missing.
 * Only node:* here.
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import fs from "node:fs";

const DOMAIN = "agentos-approval-v1\n";

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (process.env.AGENTOS_APPROVAL_TEST_KEY !== "1")
  fail("Test rig only: set AGENTOS_APPROVAL_TEST_KEY=1 to use this.");

const [command, ...rest] = process.argv.slice(2);
const args = {};
for (let i = 0; i < rest.length; i += 2) {
  if (!rest[i]?.startsWith("--") || rest[i + 1] === undefined)
    fail(`Expected --name value pairs, got ${rest[i]}`);
  args[rest[i].slice(2)] = rest[i + 1];
}

function need(name) {
  if (!args[name]) fail(`--${name} is needed`);
  return args[name];
}

const base = need("base").replace(/\/+$/, "");
const origin = new URL(base).origin;

/** The headers the owner's page sends, so the server's guards let it in */
function headers(json) {
  return {
    origin,
    "sec-fetch-site": "same-origin",
    cookie: need("cookie"),
    ...(json ? { "content-type": "application/json" } : {}),
  };
}

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: headers(body !== undefined),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}

/** The 65-byte X9.63 point, as the iPhone's SecKeyCopyExternalRepresentation gives it */
function rawPoint(publicKey) {
  const jwk = publicKey.export({ format: "jwk" });
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x, "base64url"),
    Buffer.from(jwk.y, "base64url"),
  ]);
}

function loadKey(file, make) {
  if (fs.existsSync(file))
    return createPrivateKey(fs.readFileSync(file, "utf8"));
  if (!make) fail(`No key at ${file}: run enrol first`);
  const { privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  fs.writeFileSync(file, privateKey.export({ format: "pem", type: "pkcs8" }), {
    mode: 0o600,
  });
  return privateKey;
}

/** Canonical JSON as the server writes it (lib/owner-approval/canonical.ts) */
function canonical(value) {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new TypeError("not canonical");
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  throw new TypeError("not canonical");
}

async function main() {
  if (command === "enrol") {
    const privateKey = loadKey(need("key"), true);
    const point = rawPoint(createPublicKey(privateKey));
    const keyId = createHash("sha256")
      .update(point)
      .digest()
      .subarray(0, 16)
      .toString("hex");
    const res = await call("POST", "/api/approvals/keys", {
      publicKey: point.toString("base64"),
      deviceName: args.name ?? "Test rig key",
      test: true,
    });
    console.log(JSON.stringify({ keyId, ...res }, null, 2));
    return;
  }
  if (command === "pending") {
    const res = await call("GET", "/api/approvals/challenges");
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (command === "deny") {
    const id = need("id");
    console.log(
      JSON.stringify(
        await call("POST", `/api/approvals/challenges/${id}/deny`),
        null,
        2
      )
    );
    return;
  }
  if (command === "sign") {
    const privateKey = loadKey(need("key"), false);
    const id = need("id");
    const got = await call("GET", `/api/approvals/challenges/${id}`);
    if (got.status !== 200) fail(JSON.stringify(got));
    const view = got.body;
    // As the phone will: rebuild the bytes from the fields it shows, and
    // refuse when they differ from what the server says to sign
    const bytes = Buffer.from(DOMAIN + canonical(view.challenge), "utf8");
    if (!bytes.equals(Buffer.from(view.bytes, "base64")))
      fail("The server's bytes don't match its fields: not signing");
    console.error(`Signing: ${view.summary} [${view.words.join(" ")}]`);
    const point = rawPoint(createPublicKey(privateKey));
    const keyId = createHash("sha256")
      .update(point)
      .digest()
      .subarray(0, 16)
      .toString("hex");
    const signature = sign("sha256", bytes, {
      key: privateKey,
      dsaEncoding: "der",
    }).toString("base64");
    const res = await call("POST", `/api/approvals/challenges/${id}/sign`, {
      keyId,
      signature,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  fail("Commands: enrol, pending, sign, deny");
}

main().catch((error) => fail(String(error)));
