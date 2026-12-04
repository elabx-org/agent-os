/**
 * Where a chat's browser may go. Pure: the server passes in what it knows
 * (the chat's own dev servers' ports, the owner's allowed sites, the hosts
 * allowed once, the refused ports, what DNS said).
 *
 * By default only:
 *  - http and https; never file:, chrome:, data:, javascript:, blob: or a
 *    URL with a user name or password in it;
 *  - loopback (localhost, 127/8, ::1) on a port a dev server of the chat's
 *    own project (or the chat itself) listens on, never AgentOS's own port
 *    or the port proxy's refused ports;
 *  - this server's own preview links (/proxy/<port>/, <port>.<base>), read
 *    as the loopback address they stand for;
 *  - a site on the owner's list for this project or every project (the host
 *    and its subdomains), or one the owner allowed once for this chat.
 * A public site not on the list is "ask": the owner is asked in the panel.
 * A private address (RFC 1918, CGNAT, ULA, an intranet name) is refused
 * unless the owner listed that very host; link-local, metadata and reserved
 * addresses are always refused. After DNS (checkResolved) every address a
 * name gives must be allowed too, so a public name that points inside (or
 * at loopback) is refused, listed or not (DNS rebinding); the server
 * connects to the address it checked.
 */

import { classifyHost, classifyIp, type AddressKind } from "./address";
import { parseProxyPath, matchProxyHost } from "../port-proxy-target";
import { HOST_MAX, URL_MAX, type AllowEntry, type BrowserCode } from "./types";

export interface PolicyContext {
  /** Loopback ports the chat's own project's servers listen on */
  ownPorts: ReadonlySet<number>;
  /** Ports never reached: AgentOS's own, 3011, the proxy's deny list */
  refusedPort: (port: number) => boolean;
  /** The owner's allowed sites */
  allow: readonly AllowEntry[];
  /** The chat's project, for the list's per-project entries */
  projectId: string | null;
  /** Hosts the owner allowed once for this chat */
  once: ReadonlySet<string>;
}

export type UrlDecision =
  | {
      ok: true;
      url: string;
      host: string;
      port: number;
      kind: AddressKind;
      /** Why: the chat's own dev server, the owner's list, allowed once */
      why: "own" | "listed" | "once";
    }
  | { ok: false; code: BrowserCode; host?: string; kind?: AddressKind };

export const defaultPort = (protocol: string) =>
  protocol === "https:" ? 443 : 80;

/** "[::1]" -> "::1"; trailing dot dropped */
export const bareHost = (host: string): string =>
  host
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();

/** The owner listed this host (or a parent of it) for this project or all */
export function listed(
  host: string,
  allow: readonly AllowEntry[],
  projectId: string | null
): boolean {
  const h = bareHost(host);
  return allow.some(
    (e) =>
      (e.projectId === null || e.projectId === projectId) &&
      (h === e.host || h.endsWith(`.${e.host}`))
  );
}

function onceAllowed(host: string, once: ReadonlySet<string>): boolean {
  const h = bareHost(host);
  for (const o of once) if (h === o || h.endsWith(`.${o}`)) return true;
  return false;
}

/**
 * A URL the chat (or a page) wants, before DNS. Anything that parses
 * oddly, or isn't plainly http(s), is refused rather than guessed at
 */
export function checkUrl(raw: string, ctx: PolicyContext): UrlDecision {
  if (typeof raw !== "string" || !raw || raw.length > URL_MAX)
    return { ok: false, code: "bad_url" };
  if (/[\s\u0000-\u001f\\]/.test(raw)) return { ok: false, code: "bad_url" };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, code: "bad_url" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return { ok: false, code: "scheme" };
  if (url.username || url.password) return { ok: false, code: "userinfo" };
  const host = bareHost(url.hostname);
  if (!host || host.length > HOST_MAX) return { ok: false, code: "bad_url" };
  const port = url.port ? Number(url.port) : defaultPort(url.protocol);
  const kind = classifyHost(host);
  const base = { host, kind };
  switch (kind) {
    case "loopback":
      if (ctx.refusedPort(port))
        return { ok: false, code: "port_refused", ...base };
      if (ctx.ownPorts.has(port))
        return { ok: true, url: url.href, port, why: "own", ...base };
      return { ok: false, code: "not_yours", ...base };
    case "metadata":
    case "linklocal":
    case "reserved":
      return { ok: false, code: "blocked_address", ...base };
    case "private":
      if (listed(host, ctx.allow, ctx.projectId))
        return { ok: true, url: url.href, port, why: "listed", ...base };
      return { ok: false, code: "private", ...base };
    case "public":
      if (listed(host, ctx.allow, ctx.projectId))
        return { ok: true, url: url.href, port, why: "listed", ...base };
      if (onceAllowed(host, ctx.once))
        return { ok: true, url: url.href, port, why: "once", ...base };
      return { ok: false, code: "asked", ...base };
  }
}

export type ResolvedDecision =
  | { ok: true; address: string }
  | { ok: false; code: BrowserCode; address?: string };

/**
 * What DNS gave for a host checkUrl let through: every address must be
 * allowed for that host (one bad one refuses it all), and the first good
 * one is the one to connect to, so nothing resolves it again
 */
export function checkResolved(
  decision: Extract<UrlDecision, { ok: true }>,
  addresses: readonly string[]
): ResolvedDecision {
  if (addresses.length === 0) return { ok: false, code: "nav_failed" };
  for (const address of addresses) {
    const kind = classifyIp(address);
    if (kind === null) return { ok: false, code: "blocked_address", address };
    if (kind === "loopback") {
      // Only a host that is loopback itself (localhost) may reach loopback
      if (decision.kind !== "loopback")
        return { ok: false, code: "blocked_address", address };
      continue;
    }
    if (kind === "metadata" || kind === "linklocal" || kind === "reserved")
      return { ok: false, code: "blocked_address", address };
    if (kind === "private") {
      // Inside only for a private host the owner listed (nas.lan,
      // 192.168.1.20); a public name that answers with an inside address is
      // refused even when listed
      if (decision.why !== "listed" || decision.kind !== "private")
        return { ok: false, code: "blocked_address", address };
      continue;
    }
    // A public address for a loopback host ("localhost" pointing out)
    if (decision.kind === "loopback")
      return { ok: false, code: "blocked_address", address };
  }
  return { ok: true, address: addresses[0] };
}

/**
 * This server's own preview link (https://agent.example/proxy/5173/runs,
 * or https://5173.preview.example/runs) as the loopback address it stands
 * for; null when it isn't one
 */
export function fromPreviewLink(
  raw: string,
  where: { origin: string | null; subdomainBase: string | null }
): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const sub = matchProxyHost(url.host, where.subdomainBase);
  if (sub !== null)
    return `http://127.0.0.1:${sub}${url.pathname}${url.search}${url.hash}`;
  if (!where.origin) return null;
  let origin: URL;
  try {
    origin = new URL(where.origin);
  } catch {
    return null;
  }
  if (url.origin !== origin.origin) return null;
  const path = parseProxyPath(`${url.pathname}${url.search}`);
  if (!path) return null;
  if (path.kind === "redirect")
    return `http://127.0.0.1:${path.location.split("/")[2]}/`;
  if (path.kind !== "ok") return null;
  // What the app sees through the proxy: the rest of the path (proxy), or
  // the whole path (absproxy)
  return `http://127.0.0.1:${path.port}${path.upstreamPath}${url.hash}`;
}

/**
 * An allowed site as the owner typed it ("https://GitHub.com/x",
 * "*.github.com", "github.com"): the bare host, or why not. Loopback is
 * never listed (the chat's own servers are always allowed, AgentOS never);
 * nor are link-local, metadata or reserved addresses
 */
export function normalizeAllowHost(
  input: unknown
): { ok: true; host: string } | { ok: false; error: string } {
  if (typeof input !== "string") return { ok: false, error: "Give a site" };
  let text = input.trim().toLowerCase();
  if (!text || text.length > URL_MAX)
    return { ok: false, error: "Give a site" };
  text = text.replace(/^\*\./, "");
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(text)) text = `http://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: "That isn't a site's address" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return { ok: false, error: "Only web sites (http and https)" };
  if (url.username || url.password)
    return { ok: false, error: "Leave out the user name and password" };
  const host = bareHost(url.hostname);
  if (!host || host.length > HOST_MAX)
    return { ok: false, error: "That isn't a site's address" };
  const kind = classifyHost(host);
  if (kind === "loopback")
    return {
      ok: false,
      error: "Local previews are always allowed. AgentOS itself never is",
    };
  if (kind === "metadata" || kind === "linklocal" || kind === "reserved")
    return { ok: false, error: "That address is never allowed" };
  return { ok: true, host };
}
