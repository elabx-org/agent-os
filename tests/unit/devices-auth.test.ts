import { before, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";

// Sign-in on (fake provider; nothing is fetched) over a real database, in
// its own process since lib/auth.ts caches its config and lib/db its path
const home = mkdtempSync(path.join(tmpdir(), "agentos-devices-"));
process.env.AGENT_OS_HOME = home;
process.env.DB_PATH = path.join(home, "test.db");
process.env.OIDC_ISSUER = "https://auth.invalid";
process.env.OIDC_CLIENT_ID = "agent-os";
process.env.OIDC_CLIENT_SECRET = "test";
process.env.AGENT_OS_PUBLIC_URL = "https://agent.example.com";
const SECRET = "x".repeat(32);
process.env.AUTH_SECRET = SECRET;

let auth: typeof import("../../lib/auth");
let devices: typeof import("../../lib/devices");
let proof: typeof import("../../lib/user-proof");
let route: typeof import("../../app/api/devices/route");

before(async () => {
  auth = await import("../../lib/auth");
  devices = await import("../../lib/devices");
  proof = await import("../../lib/user-proof");
  route = await import("../../app/api/devices/route");
});

const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** A session cookie as lib/auth.ts signs it */
function cookieFor(value: object): string {
  const body = Buffer.from(JSON.stringify(value)).toString("base64url");
  const mac = createHmac("sha256", SECRET).update(body).digest("base64url");
  return `${body}.${mac}`;
}

const exp = () => Math.floor(Date.now() / 1000) + 86400;

function req(token: string, ua = CHROME): IncomingMessage {
  return {
    headers: { cookie: `agentos_session=${token}`, "user-agent": ua },
    socket: { remoteAddress: "10.0.0.5" },
  } as unknown as IncomingMessage;
}

/** The cookie value inside a Set-Cookie header */
const valueOf = (setCookie: string) =>
  setCookie.split(";")[0].slice("agentos_session=".length);

function userRequest(token: string, init: RequestInit = {}): Request {
  return new Request("https://agent.example.com/api/devices", {
    ...init,
    headers: new Headers({
      host: "agent.example.com",
      origin: "https://agent.example.com",
      "sec-fetch-site": "same-origin",
      "x-forwarded-proto": "https",
      "user-agent": CHROME,
      cookie: `${proof.USER_PROOF_COOKIE}=${proof.userSecret()}; agentos_session=${token}`,
    }),
  });
}

test("a cookie from before devices keeps working and is adopted once", () => {
  const legacyExp = exp();
  const legacy = cookieFor({ sub: "me", name: "Me", exp: legacyExp });
  const first = auth.currentSession(req(legacy));
  assert.ok(first?.did, "adopted as a device");
  // Parallel requests with the same old cookie land on the same device
  assert.equal(auth.currentSession(req(legacy))?.did, first.did);
  // The next page gets the cookie back with its id, and the same expiry
  const update = auth.sessionCookieUpdate(req(legacy))!;
  assert.match(update, /^agentos_session=/);
  assert.match(update, /HttpOnly; Secure; SameSite=Lax/);
  const renewed = valueOf(update);
  const payload = JSON.parse(
    Buffer.from(renewed.split(".")[0], "base64url").toString()
  );
  assert.equal(payload.did, first.did);
  assert.equal(payload.exp, legacyExp);
  // A cookie that already has its id isn't re-issued
  assert.equal(auth.sessionCookieUpdate(req(renewed)), null);
  assert.equal(auth.currentSession(req(renewed))?.did, first.did);
  const list = devices.listDevices("me", first.did)!;
  assert.equal(list.length, 1);
  assert.equal(list[0].label, "Chrome on Windows");
});

test("signing a device out refuses its cookie at once, old and new", () => {
  const legacy = cookieFor({ sub: "me", name: "Me", exp: exp() });
  const did = auth.currentSession(req(legacy))!.did!;
  const renewed = valueOf(auth.sessionCookieUpdate(req(legacy))!);
  devices.endDevices("me", (r) => r.id === did);
  assert.equal(auth.currentSession(req(renewed)), null);
  // The pre-update cookie maps to the same, ended device: not re-adopted
  assert.equal(auth.currentSession(req(legacy)), null);
  assert.equal(auth.isAllowed(req(legacy), "/api/sessions"), false);
});

test("a cookie naming an unknown device is refused, even well signed", () => {
  const forged = cookieFor({ sub: "me", name: "Me", exp: exp(), did: "nope" });
  assert.equal(auth.currentSession(req(forged)), null);
});

test("the watchdog and same-container tools on loopback still need no cookie", () => {
  const loopback = {
    headers: {},
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as IncomingMessage;
  assert.equal(auth.isAllowed(loopback, "/"), true);
  assert.equal(auth.isAllowed(loopback, "/api/sessions"), true);
});

test("requireUser: an ended device's cookie is no session", () => {
  const did = devices.createDevice({
    sub: "me",
    label: "Safari on Mac",
    expiresAt: Date.now() + 86_400_000,
  })!;
  const token = cookieFor({ sub: "me", name: "Me", exp: exp(), did });
  const post = () => userRequest(token, { method: "POST" });
  assert.deepEqual(proof.requireUser(post()), { ok: true });
  devices.endDevices("me", (r) => r.id === did);
  assert.deepEqual(proof.requireUser(post()), {
    ok: false,
    reason: "no_session",
  });
});

test("API: list marks this device; sign out one, then everywhere else", async () => {
  const mk = (label: string) =>
    devices.createDevice({
      sub: "owner",
      label,
      expiresAt: Date.now() + 86_400_000,
    })!;
  const mine = mk("iPhone, AgentOS app");
  const other = mk("Chrome on Windows");
  const third = mk("Edge on Windows");
  const token = cookieFor({ sub: "owner", name: "O", exp: exp(), did: mine });

  const listed = await (await route.GET(userRequest(token))).json();
  assert.equal(listed.enabled, true);
  assert.deepEqual(
    listed.devices.map((d: { label: string; current: boolean }) => [
      d.label,
      d.current,
    ])[0],
    ["iPhone, AgentOS app", true]
  );
  assert.equal(listed.devices.length, 3);

  // Not from the user's page (an agent on loopback with no proof): refused
  const agent = new Request("http://localhost:3011/api/devices", {
    headers: { cookie: `agentos_session=${token}` },
  });
  assert.equal((await route.GET(agent)).status, 403);
  const agentPost = new Request("http://localhost:3011/api/devices", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ endOthers: true }),
  });
  assert.equal((await route.POST(agentPost)).status, 403);

  const one = await route.POST(
    userRequest(token, {
      method: "POST",
      body: JSON.stringify({ end: other }),
    })
  );
  assert.deepEqual(await one.json(), { ended: 1 });
  assert.equal(devices.deviceActive(other), false);

  const rest = await route.POST(
    userRequest(token, {
      method: "POST",
      body: JSON.stringify({ endOthers: true }),
    })
  );
  assert.deepEqual(await rest.json(), { ended: 1 });
  assert.equal(devices.deviceActive(third), false);
  assert.equal(devices.deviceActive(mine), true);

  // Another account's device can't be ended from here
  const theirs = devices.createDevice({
    sub: "someone",
    label: "X",
    expiresAt: Date.now() + 86_400_000,
  })!;
  const cross = await route.POST(
    userRequest(token, {
      method: "POST",
      body: JSON.stringify({ end: theirs }),
    })
  );
  assert.deepEqual(await cross.json(), { ended: 0 });
  assert.equal(devices.deviceActive(theirs), true);
});

test("the device list survives a restart (it's in the database)", () => {
  const did = devices.createDevice({
    sub: "me",
    label: "Firefox on Linux",
    expiresAt: Date.now() + 86_400_000,
  })!;
  devices.endDevices("me", (r) => r.label === "Safari on Mac");
  // A fresh process: memory empty, the rows come back from SQLite
  (globalThis as { __agentosDevices?: unknown }).__agentosDevices = undefined;
  assert.equal(devices.deviceActive(did), true);
  const ended = devices
    .listDevices("me", null)!
    .find((d) => d.label === "Safari on Mac");
  assert.equal(ended, undefined);
});

test("an ended old cookie stays ended when its text is altered", () => {
  const legacy = cookieFor({ sub: "me", name: "Altered", exp: exp() });
  const did = auth.currentSession(req(legacy))!.did!;
  devices.endDevices("me", (r) => r.id === did);
  const before = devices.listDevices("me", null)!.length;
  const [body, mac] = legacy.split(".");
  // The same signature written differently: the last character's spare
  // bits, padding, extra parts and stray characters
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const last = alphabet.indexOf(mac.at(-1)!);
  const spare = alphabet[(last & ~3) | ((last + 1) & 3)];
  const variants = [
    `${legacy}.x`,
    `${legacy}=`,
    `${legacy}..`,
    `${legacy}!`,
    `${body}.${mac.slice(0, -1)}${spare}`,
  ];
  for (const variant of variants) {
    assert.equal(auth.currentSession(req(variant)), null, variant);
    assert.equal(auth.isAllowed(req(variant), "/api/sessions"), false);
    assert.equal(auth.sessionCookieUpdate(req(variant)), null);
  }
  // None of them made a new device
  assert.equal(devices.listDevices("me", null)!.length, before);
});

test("an old cookie first seen on a socket upgrade: signing out closes it", () => {
  const legacy = cookieFor({ sub: "me", name: "Socket", exp: exp() });
  let destroyed = false;
  const socket = {
    destroy() {
      destroyed = true;
    },
    once() {},
  } as unknown as import("node:stream").Duplex;
  // No page load first: the terminal socket is the cookie's first use
  auth.watchDeviceSocket(req(legacy), socket);
  assert.equal(auth.isAllowed(req(legacy), "/ws/terminal"), true);
  const did = auth.currentSession(req(legacy))!.did!;
  devices.endDevices("me", (r) => r.id === did);
  assert.equal(destroyed, true);
});
