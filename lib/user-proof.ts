/**
 * Proof that a request comes from the user's browser, not an agent: a
 * per-boot secret in an HttpOnly cookie that server.ts issues only on
 * same-origin page navigations. Agents run as the same Unix user, so this
 * raises the bar to deliberate header forgery; it isn't isolation.
 *
 * Without sign-in (a Mac in machine mode, a LAN server) it is only that
 * bar: a loopback GET that looks like a plain-http navigation gets the
 * cookie (the Mac app's own menu asks for it that way,
 * mac/Sources/Backend.swift userCall), and any process of the same user
 * can send the same headers. With sign-in set up, every owner-only call
 * also needs the user's sign-in cookie, which sessions don't have.
 */

import { randomBytes, timingSafeEqual } from "crypto";
import type { IncomingMessage, ServerResponse } from "http";
import { authConfig, currentSession } from "./auth";
import { edgeTrustOf } from "./edge-trust";
import { noteOwnerProof } from "./owner-approval/note";

export const USER_PROOF_COOKIE = "agentos_u";

/** Same-origin page the client loads in a hidden iframe to get a fresh cookie */
export const USER_PROOF_PATH = "/api/user-proof";

export type UserProofFailure =
  | "agent_origin"
  | "cross_site"
  | "no_proof"
  | "no_session";

export type UserProof = { ok: true } | { ok: false; reason: UserProofFailure };

// server.ts and the Next route bundles are separate module graphs in one
// process: the secret lives on globalThis so both see the same one
const globalForProof = globalThis as typeof globalThis & {
  __agentosUserSecret?: string;
};

/** The per-boot secret (random 32 bytes on globalThis, never on disk) */
export function userSecret(): string {
  globalForProof.__agentosUserSecret ??= randomBytes(32).toString("base64url");
  return globalForProof.__agentosUserSecret;
}

type HeaderValue = string | string[] | null | undefined;

/** A header's first value (proxies may append to a list) */
const first = (value: HeaderValue) =>
  (Array.isArray(value) ? value[0] : value)?.split(",")[0].trim() || null;

/**
 * Every value of a cookie: a sibling subdomain (port proxy subdomain mode)
 * can plant a second agentos_u, and the browser sends both
 */
function readCookies(header: HeaderValue, name: string): string[] {
  const raw = Array.isArray(header) ? header.join(";") : (header ?? "");
  const values: string[] = [];
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) values.push(rest.join("="));
  }
  return values;
}

function isSecret(values: string[]): boolean {
  const expected = Buffer.from(userSecret());
  return values.some((value) => {
    const given = Buffer.from(value);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** The request carries this boot's proof cookie (the user's browser) */
export function hasUserCookie(req: Request): boolean {
  if (req.headers.get("x-agentos-origin")?.toLowerCase() === "agent")
    return false;
  return isSecret(readCookies(req.headers.get("cookie"), USER_PROOF_COOKIE));
}

/** Origin is this site, as the browser sees it (directly or via the proxy) */
function originMatches(
  origin: string | null,
  host: string | null,
  forwardedHost: string | null
): boolean {
  if (!origin) return false;
  try {
    const { host: originHost } = new URL(origin);
    return originHost === first(host) || originHost === first(forwardedHost);
  } catch {
    return false;
  }
}

/**
 * Browsers send Sec-Fetch-* only to secure origins (https, localhost), so a
 * page on plain http (a LAN address, the e2e server) has none: there the
 * Origin match alone says it's this site's page, as Sec-Fetch-Site would
 */
function insecureBrowser(site: string | null, proto: HeaderValue): boolean {
  return site === null && first(proto) !== "https";
}

/**
 * For route handlers (Web Request / NextRequest); fails closed. Phone
 * approval's log (lib/owner-approval/note.ts) notes the answer: it never
 * changes it
 */
export function requireUser(req: Request): UserProof {
  const proof = checkUser(req, true);
  noteOwnerProof(req, proof.ok);
  return proof;
}

/**
 * requireUser without the per-boot proof cookie, for the one call that
 * can't re-prove: the iOS app registering its phone (a fetch it injects
 * into its page, which outlives a server restart and never loads the
 * proof page). Still refuses an agent's marker and another site, and
 * with sign-in set up still needs the user signed in.
 */
export function requireUserPage(req: Request): UserProof {
  return checkUser(req, false);
}

/**
 * requireUser for a WebSocket handshake. Chromium and Safari send no
 * Sec-Fetch-* on a handshake, on https too, so a missing one is not
 * another site: a browser always sends Origin there and a page can't set
 * it, so the Origin match says whose page it is. A Sec-Fetch-Site that is
 * present must still say same-origin. The proof cookie and the sign-in
 * are asked for as ever.
 */
export function requireUserSocket(req: Request): UserProof {
  return checkUser(req, true, true);
}

function checkUser(
  req: Request,
  proofCookie: boolean,
  socket = false
): UserProof {
  const headers = req.headers;
  if (headers.get("x-agentos-origin")?.toLowerCase() === "agent") {
    return { ok: false, reason: "agent_origin" };
  }
  const site = headers.get("sec-fetch-site");
  if (
    (site !== "same-origin" &&
      !(socket && site === null) &&
      !insecureBrowser(site, headers.get("x-forwarded-proto"))) ||
    !originMatches(
      headers.get("origin"),
      headers.get("host"),
      headers.get("x-forwarded-host")
    )
  ) {
    return { ok: false, reason: "cross_site" };
  }
  const cookies = headers.get("cookie");
  if (proofCookie && !isSecret(readCookies(cookies, USER_PROOF_COOKIE))) {
    return { ok: false, reason: "no_proof" };
  }
  // currentSession takes Node's request but only reads its cookie header
  // (and the user agent, to name a device it adopts)
  const session = () =>
    currentSession({
      headers: {
        cookie: cookies ?? "",
        "user-agent": headers.get("user-agent") ?? undefined,
      },
    } as IncomingMessage);
  if (authConfig() && !session()) {
    return { ok: false, reason: "no_session" };
  }
  return { ok: true };
}

/**
 * The user's own browser on an Agent-OS page, for reads that only need to
 * know it's a page of ours (a same-origin GET carries no Origin): the
 * per-boot proof cookie, Sec-Fetch-Site same-origin (or plain http), and
 * no agent marker. Loopback tools pass none of these by default.
 */
export function isUserPageRequest(req: Request): boolean {
  const headers = req.headers;
  if (headers.get("x-agentos-origin")?.toLowerCase() === "agent") return false;
  const site = headers.get("sec-fetch-site");
  if (
    site !== "same-origin" &&
    !insecureBrowser(site, headers.get("x-forwarded-proto"))
  ) {
    return false;
  }
  return isSecret(readCookies(headers.get("cookie"), USER_PROOF_COOKIE));
}

function isHttps(req: IncomingMessage): boolean {
  return (
    first(req.headers["x-forwarded-proto"]) === "https" ||
    !!(req.socket as { encrypted?: boolean } | undefined)?.encrypted
  );
}

/** A page or iframe the user's browser opened on this site, not a fetch */
function isUserNavigation(req: IncomingMessage): boolean {
  const h = req.headers;
  const site = first(h["sec-fetch-site"]);
  const dest = first(h["sec-fetch-dest"]);
  if (
    req.method !== "GET" ||
    first(h["x-agentos-origin"])?.toLowerCase() === "agent"
  ) {
    return false;
  }
  // Plain http: no Sec-Fetch-*, but navigations ask to upgrade and want HTML
  if (insecureBrowser(site, h["x-forwarded-proto"]) && !isHttps(req)) {
    return (
      first(h["upgrade-insecure-requests"]) === "1" &&
      !!first(h["accept"])?.includes("text/html")
    );
  }
  return (
    first(h["sec-fetch-mode"]) === "navigate" &&
    (dest === "document" || dest === "iframe") &&
    (site === "same-origin" || site === "none")
  );
}

/** server.ts: sets the cookie on same-origin document/iframe navigations */
export function issueUserProof(
  req: IncomingMessage,
  res: ServerResponse
): void {
  if (!isUserNavigation(req)) return;
  // Only to whoever may use this server: this machine by its own name, an
  // open server, or someone signed in. Never to a page on someone else's
  // name (DNS rebinding), and never to an anonymous caller fetching a
  // public path (the proof lets a browser past a machine's "agents off")
  const trust = edgeTrustOf(req, !!authConfig());
  if (trust === "foreign_host") return;
  if (trust === "sign_in" && !currentSession(req)) return;
  if (isSecret(readCookies(req.headers.cookie, USER_PROOF_COOKIE))) return;
  const https = isHttps(req);
  // No Max-Age: the secret only lives as long as this server process
  const cookie = `${USER_PROOF_COOKIE}=${userSecret()}; Path=/; HttpOnly; SameSite=Strict${https ? "; Secure" : ""}`;
  const existing = res.getHeader("Set-Cookie");
  res.setHeader(
    "Set-Cookie",
    existing === undefined
      ? cookie
      : [...(Array.isArray(existing) ? existing : [String(existing)]), cookie]
  );
}
