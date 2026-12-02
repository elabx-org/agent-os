/**
 * Sign-in through an OpenID Connect provider (Authelia), enforced by
 * server.ts for every request and terminal connection.
 *
 * Off unless configured: with no OIDC settings AgentOS relies on whatever
 * sits in front of it, and server.ts won't start it on the network that way
 * (lib/edge-trust.ts startDecision). Settings come from the
 * environment or $AGENT_OS_HOME/auth.json (mode 600):
 *
 *   issuer        OIDC_ISSUER          https://auth.example.com
 *   clientId      OIDC_CLIENT_ID
 *   clientSecret  OIDC_CLIENT_SECRET
 *   publicUrl     AGENT_OS_PUBLIC_URL  https://agent.example.com
 *   sessionSecret AUTH_SECRET          32+ random bytes; changing it signs everyone out
 *   groups        OIDC_ALLOWED_GROUPS  comma-separated; empty allows any user
 *
 * The browser gets a signed session cookie. The iOS app signs in the same
 * way inside its web view.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import type { IncomingMessage, ServerResponse } from "http";
import { edgeTrustOf, FOREIGN_HOST_MESSAGE } from "./edge-trust";
import type { Duplex } from "stream";
import {
  createDevice,
  deviceActive,
  deviceLabel,
  deviceSeen,
  endDevices,
  legacyDevice,
  trackDeviceSocket,
} from "./devices";

const SESSION_COOKIE = "agentos_session";
const LOGIN_COOKIE = "agentos_login";
const SESSION_DAYS = 30;
const LOGIN_MINUTES = 10;

interface AuthConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  publicUrl: string;
  sessionSecret: string;
  groups: string[];
}

interface Session {
  sub: string;
  name: string;
  exp: number;
  /** Its device (lib/devices.ts); absent on cookies from before devices */
  did?: string;
}

interface LoginState {
  state: string;
  verifier: string;
  nonce: string;
  returnTo: string;
  exp: number;
}

interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
  issuer: string;
}

let cachedConfig: AuthConfig | null | undefined;

export function authConfig(): AuthConfig | null {
  if (cachedConfig !== undefined) return cachedConfig;
  const env = process.env;
  let file: Record<string, unknown> = {};
  const home = env.AGENT_OS_HOME || path.join(os.homedir(), ".agent-os");
  try {
    file = JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8"));
  } catch {
    // No file: environment only
  }
  const pick = (envKey: string, fileKey: string) =>
    (env[envKey] ?? (file[fileKey] as string | undefined) ?? "").trim();

  const config = {
    issuer: pick("OIDC_ISSUER", "issuer").replace(/\/$/, ""),
    clientId: pick("OIDC_CLIENT_ID", "clientId"),
    clientSecret: pick("OIDC_CLIENT_SECRET", "clientSecret"),
    publicUrl: pick("AGENT_OS_PUBLIC_URL", "publicUrl").replace(/\/$/, ""),
    sessionSecret: pick("AUTH_SECRET", "sessionSecret"),
    groups: (env.OIDC_ALLOWED_GROUPS ??
      (Array.isArray(file.groups) ? file.groups.join(",") : "") ??
      "")
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean),
  };
  const missing = (
    ["issuer", "clientId", "clientSecret", "publicUrl", "sessionSecret"] as const
  ).filter((k) => !config[k]);
  if (missing.length === 5) {
    cachedConfig = null;
  } else if (missing.length) {
    // Half-configured must not mean open
    throw new Error(`OIDC sign-in is missing: ${missing.join(", ")}`);
  } else if (config.sessionSecret.length < 32) {
    throw new Error("AUTH_SECRET must be at least 32 characters");
  } else {
    cachedConfig = config;
  }
  if (cachedConfig) {
    console.log(`> Sign-in required via ${cachedConfig.issuer}`);
  }
  return cachedConfig;
}

// --- Signed values ---

const b64 = (data: Buffer | string) => Buffer.from(data).toString("base64url");

function sign(value: object, secret: string): string {
  const body = b64(JSON.stringify(value));
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

function verify<T extends { exp: number }>(
  token: string | undefined,
  secret: string
): T | null {
  if (!token) return null;
  // Exactly as sign() wrote it: base64url decoding forgives padding, stray
  // characters and spare bits, so one signature has many spellings
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, mac] = parts;
  if (!body || !mac) return null;
  const expected = Buffer.from(
    createHmac("sha256", secret).update(body).digest("base64url")
  );
  const given = Buffer.from(mac);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }
  try {
    const value = JSON.parse(Buffer.from(body, "base64url").toString()) as T;
    return value.exp > Date.now() / 1000 ? value : null;
  } catch {
    return null;
  }
}

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("base64url");

/**
 * An old cookie's key in auth_devices: its signed body, which the
 * signature pins, never the cookie's raw text
 */
const legacyKey = (token: string) => sha256(token.split(".")[0]);

// --- Cookies ---

function readCookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

function cookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function sessionCookie(config: AuthConfig, session: Session): string {
  const maxAge = Math.max(0, session.exp - Math.floor(Date.now() / 1000));
  return cookie(SESSION_COOKIE, sign(session, config.sessionSecret), maxAge);
}

// --- The gate ---

/** Paths reachable without signing in: the sign-in itself and static assets */
function isPublic(pathname: string): boolean {
  return (
    pathname.startsWith("/auth/") ||
    pathname.startsWith("/_next/static/") ||
    /^\/(favicon\.ico|icon[^/]*|apple-icon[^/]*|manifest\.webmanifest)$/.test(
      pathname
    )
  );
}

/**
 * A cookie from before devices, as its device: adopted on first use (one
 * row per cookie, found again by its hash), so the update signs nobody
 * out. undefined: the row couldn't be saved, and the cookie still works
 * as it did; null: the devices can't be read, so it's refused.
 */
function adoptLegacy(
  req: IncomingMessage,
  token: string,
  session: Session
): string | null | undefined {
  const hash = legacyKey(token);
  const found = legacyDevice(hash);
  if (found.kind === "device") return found.id;
  if (found.kind === "unreadable") return null;
  return (
    createDevice({
      sub: session.sub,
      label: deviceLabel(req.headers["user-agent"]),
      expiresAt: session.exp * 1000,
      legacyHash: hash,
    }) ?? undefined
  );
}

/** The signed cookie, checked against its device; did filled in when adopted */
function resolveSession(req: IncomingMessage, adopt: boolean): Session | null {
  const config = authConfig();
  if (!config) return null;
  const token = readCookie(req, SESSION_COOKIE);
  const session = verify<Session>(token, config.sessionSecret);
  if (!session || !token) return null;
  let did: string | null | undefined = session.did;
  if (!did) {
    if (!adopt) {
      const found = legacyDevice(legacyKey(token));
      if (found.kind === "unknown") return session;
      did = found.kind === "device" ? found.id : null;
    } else {
      did = adoptLegacy(req, token, session);
      if (did === undefined) return session;
    }
  }
  if (!did || !deviceActive(did)) return null;
  deviceSeen(did);
  return { ...session, did };
}

export function currentSession(req: IncomingMessage): Session | null {
  return resolveSession(req, true);
}

/**
 * server.ts, on a request that passed the gate: a cookie from before
 * devices that has been adopted gets its device id, keeping its expiry
 */
export function sessionCookieUpdate(req: IncomingMessage): string | null {
  const config = authConfig();
  if (!config) return null;
  const token = readCookie(req, SESSION_COOKIE);
  const session = verify<Session>(token, config.sessionSecret);
  if (!session || session.did) return null;
  const current = resolveSession(req, false);
  if (!current?.did) return null;
  return sessionCookie(config, current);
}

/**
 * server.ts, on every socket upgrade: a signed-in device's socket is kept,
 * so signing that device out closes it. An old cookie seen first here is
 * adopted now, as the gate would, so its socket has a device to close with
 */
export function watchDeviceSocket(req: IncomingMessage, socket: Duplex): void {
  const did = resolveSession(req, true)?.did;
  if (did) trackDeviceSocket(did, socket);
}

/**
 * Same-machine callers (the MCP server, the CLI, the watchdog) reach the
 * server on loopback by one of its own names (lib/edge-trust.ts); the rest
 * need a session. `hostVerified`: Host is already known to be ours (a port
 * proxy port host).
 */
export function isAllowed(
  req: IncomingMessage,
  pathname: string,
  options: { hostVerified?: boolean } = {}
): boolean {
  const trust = edgeTrustOf(req, !!authConfig(), options);
  if (trust === "foreign_host") return false;
  if (trust === "loopback" || trust === "open") return true;
  return isPublic(pathname) || !!currentSession(req);
}

/**
 * A cross-site page must not open a terminal: not with the user's cookie,
 * and not by riding loopback trust (with or without sign-in)
 */
export function isSameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host;
    // Either name the request carries: the front door's (X-Forwarded-Host)
    // or the one it reached (Host). AgentOS's port proxy sends the app's
    // own localhost Origin and Host with the public X-Forwarded-Host. A
    // rebinding page names itself in both, and isAllowed refuses that Host.
    const names = [req.headers["x-forwarded-host"], req.headers.host]
      .map((v) => (Array.isArray(v) ? v[0] : v)?.split(",")[0].trim().toLowerCase())
      .filter(Boolean);
    return names.includes(originHost);
  } catch {
    return false;
  }
}

/** Answers a request that wasn't allowed: pages go to sign-in, the rest 401 */
export function deny(req: IncomingMessage, res: ServerResponse): void {
  if (edgeTrustOf(req, !!authConfig()) === "foreign_host") {
    // No sign-in to send it to: say what to do instead
    res.writeHead(421, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(FOREIGN_HOST_MESSAGE);
    return;
  }
  const wantsPage =
    req.method === "GET" && (req.headers.accept ?? "").includes("text/html");
  if (wantsPage) {
    const returnTo = encodeURIComponent(req.url ?? "/");
    res.writeHead(302, { Location: `/auth/login?return=${returnTo}` });
    res.end();
    return;
  }
  res.writeHead(401, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Sign-in required" }));
}

// --- Sign-in routes ---

let discovery: Promise<Discovery> | null = null;

function discover(config: AuthConfig): Promise<Discovery> {
  discovery ??= fetch(`${config.issuer}/.well-known/openid-configuration`)
    .then((r) => {
      if (!r.ok) throw new Error(`discovery ${r.status}`);
      return r.json() as Promise<Discovery>;
    })
    .catch((error) => {
      discovery = null;
      throw error;
    });
  return discovery;
}

/** Only paths on this site: never `//host` or `/\host` */
function safeReturn(value: string | null): string {
  return value && /^\/(?![/\\])/.test(value) ? value : "/";
}

function fail(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(message);
}

/** Handles /auth/*; returns false for other paths */
export async function handleAuthRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL
): Promise<boolean> {
  const config = authConfig();
  if (!config || !url.pathname.startsWith("/auth/")) return false;

  try {
    switch (`${req.method} ${url.pathname}`) {
      case "GET /auth/login":
        await login(config, res, url);
        return true;
      case "GET /auth/callback":
        await callback(config, req, res, url);
        return true;
      case "GET /auth/logout":
      case "POST /auth/logout": {
        // This device's row ends too: its cookie is refused even if kept
        const session = resolveSession(req, false);
        if (session?.did) {
          try {
            endDevices(session.sub, (row) => row.id === session.did);
          } catch (error) {
            console.error("[auth] sign-out not saved:", error);
          }
        }
        res.writeHead(302, {
          "Set-Cookie": cookie(SESSION_COOKIE, "", 0),
          Location: "/auth/signed-out",
        });
        res.end();
        return true;
      }
      case "GET /auth/signed-out":
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          '<!doctype html><meta name="viewport" content="width=device-width">' +
            '<body style="font:16px system-ui;background:#0b0b0c;color:#e6e7ea;padding:24px">' +
            '<p>Signed out of AgentOS.</p><p><a style="color:#9ab" href="/">Sign in again</a></p>'
        );
        return true;
      default:
        fail(res, 404, "Not found");
        return true;
    }
  } catch (error) {
    console.error("[auth]", error);
    fail(res, 502, "Sign-in failed. Try again.");
    return true;
  }
}

async function login(config: AuthConfig, res: ServerResponse, url: URL) {
  const { authorization_endpoint } = await discover(config);
  const login: LoginState = {
    state: b64(randomBytes(24)),
    verifier: b64(randomBytes(48)),
    nonce: b64(randomBytes(24)),
    returnTo: safeReturn(url.searchParams.get("return")),
    exp: Math.floor(Date.now() / 1000) + LOGIN_MINUTES * 60,
  };
  const target = new URL(authorization_endpoint);
  target.search = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: `${config.publicUrl}/auth/callback`,
    scope: "openid profile email groups",
    state: login.state,
    nonce: login.nonce,
    code_challenge: sha256(login.verifier),
    code_challenge_method: "S256",
  }).toString();
  res.writeHead(302, {
    "Set-Cookie": cookie(
      LOGIN_COOKIE,
      sign(login, config.sessionSecret),
      LOGIN_MINUTES * 60
    ),
    Location: target.toString(),
    "Cache-Control": "no-store",
  });
  res.end();
}

async function callback(
  config: AuthConfig,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL
) {
  const login = verify<LoginState>(
    readCookie(req, LOGIN_COOKIE),
    config.sessionSecret
  );
  const state = url.searchParams.get("state");
  if (!login || !state || state !== login.state) {
    fail(res, 400, "This sign-in expired. Open AgentOS again.");
    return;
  }
  const providerError = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  if (providerError || !code) {
    fail(res, 403, `Sign-in was refused: ${providerError ?? "no code"}`);
    return;
  }

  const { token_endpoint, issuer } = await discover(config);
  const tokenRes = await fetch(token_endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(
        `${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`
      ).toString("base64")}`,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: `${config.publicUrl}/auth/callback`,
      code_verifier: login.verifier,
    }),
  });
  if (!tokenRes.ok) {
    throw new Error(`token endpoint ${tokenRes.status}: ${await tokenRes.text()}`);
  }
  const { id_token } = (await tokenRes.json()) as { id_token?: string };

  // The ID token came straight from the provider's token endpoint over TLS,
  // which OIDC Core (3.1.3.7) accepts in place of checking its signature.
  // Its claims are still checked.
  const claims = JSON.parse(
    Buffer.from((id_token ?? "").split(".")[1] ?? "", "base64url").toString() ||
      "{}"
  ) as {
    iss?: string;
    aud?: string | string[];
    exp?: number;
    nonce?: string;
    sub?: string;
    name?: string;
    preferred_username?: string;
    groups?: string[];
  };
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (
    claims.iss !== issuer ||
    !audience.includes(config.clientId) ||
    !claims.exp ||
    claims.exp < Date.now() / 1000 ||
    claims.nonce !== login.nonce ||
    !claims.sub
  ) {
    fail(res, 403, "The sign-in response didn't check out.");
    return;
  }
  if (
    config.groups.length &&
    !config.groups.some((g) => claims.groups?.includes(g))
  ) {
    fail(res, 403, "Your account isn't allowed to use AgentOS.");
    return;
  }

  const name = claims.name || claims.preferred_username || claims.sub;
  const clearLogin = cookie(LOGIN_COOKIE, "", 0);
  logSignIn(claims.sub);

  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  // Not saved (database busy): a cookie without a device, adopted later
  const did = createDevice({
    sub: claims.sub,
    label: deviceLabel(req.headers["user-agent"]),
    expiresAt: exp * 1000,
  });
  const session: Session = { sub: claims.sub, name, exp };
  if (did) session.did = did;

  res.writeHead(302, {
    "Set-Cookie": [sessionCookie(config, session), clearLogin],
    Location: login.returnTo,
  });
  res.end();
}

/** One line per sign-in in $AGENT_OS_HOME/auth.log */
function logSignIn(sub: string) {
  const home = process.env.AGENT_OS_HOME || path.join(os.homedir(), ".agent-os");
  const line = `${new Date().toISOString()} signed in ${sub}\n`;
  console.log(`[auth] ${line.trim()}`);
  try {
    fs.appendFileSync(path.join(home, "auth.log"), line);
  } catch {
    // Logging is best effort
  }
}
