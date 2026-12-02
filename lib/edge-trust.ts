/**
 * Who AgentOS trusts at its edge, before any sign-in check: the one place
 * that decides when a request counts as "on this machine", whether the
 * server may start at all, and whether the reverse proxy's word on who
 * signed in is believed.
 *
 * Loopback trust needs more than a loopback address: a web page whose name
 * resolves to 127.0.0.1 (DNS rebinding) reaches the server from loopback
 * too, but its requests carry the page's own name in Host. So loopback
 * trust also needs Host to be one of this server's own names:
 *
 *   localhost, 127.0.0.1, [::1]   any port: how tools, the MCP server, the
 *                                 watchdog and the Mac app's page reach it
 *   the hub's host                a linked machine only: requests the hub
 *                                 sends down the link carry the hub's name
 *                                 (lib/link/client.ts localHeaders)
 *   AGENTOS_HOSTS=a,b             more names, for a server with no sign-in
 *                                 that a proxy on the same machine reaches
 *
 * Settings (environment):
 *   AGENTOS_HOSTS=a,b                 more names this server answers to
 *   AGENTOS_INSECURE_NO_SIGNIN=1      start on the network with no sign-in
 *                                     (test rigs only)
 *   AGENTOS_TRUSTED_PROXIES=ip,cidr   only these addresses may say who
 *                                     signed in (Remote-User); unset keeps
 *                                     believing any caller
 */

import fs from "fs";
import net from "net";
import path from "path";
import type { IncomingMessage } from "http";
import { home } from "./link/secrets";

type HeaderValue = string | string[] | undefined;
type Headers = Record<string, HeaderValue>;

const first = (value: HeaderValue): string | null =>
  (Array.isArray(value) ? value[0] : value)?.split(",")[0].trim() || null;

/** The connection came from this machine's loopback */
export function isLoopbackAddress(address: string | null | undefined): boolean {
  const a = (address ?? "").toLowerCase();
  return (
    a === "::1" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a) ||
    /^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a)
  );
}

/** "Agent.Example.com:443" -> "agent.example.com"; "[::1]:3011" -> "[::1]" */
export function hostnameOf(host: string | null | undefined): string {
  const lower = (host ?? "").trim().toLowerCase();
  if (lower.startsWith("[")) return lower.slice(0, lower.indexOf("]") + 1);
  return lower.replace(/:\d*$/, "");
}

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Host names a browser can only reach on this machine's loopback */
export function isLoopbackName(host: string | null | undefined): boolean {
  return LOOPBACK_NAMES.has(hostnameOf(host));
}

/** Pure: Host is one of the server's own names (loopback names, then extras) */
export function isOwnHost(
  host: string | null | undefined,
  extra: readonly string[]
): boolean {
  // Only a tool can leave Host out: every browser sends it
  if (host === null || host === undefined || host === "") return true;
  const name = hostnameOf(host);
  return LOOPBACK_NAMES.has(name) || extra.includes(name);
}

/** Headers a front door adds: a request carrying them came through one */
function cameThroughProxy(headers: Headers): boolean {
  return !!(
    headers["x-forwarded-for"] ||
    headers["x-forwarded-host"] ||
    headers["x-real-ip"] ||
    headers["forwarded"]
  );
}

export type EdgeTrust =
  /** On this machine, by its own name: trusted like the user */
  | "loopback"
  /** No sign-in configured and not on loopback (only with the rig escape) */
  | "open"
  /** Sign-in decides (a session cookie, or a public path) */
  | "sign_in"
  /** No sign-in to fall back on, and Host isn't ours: refused */
  | "foreign_host";

export interface EdgeInput {
  signIn: boolean;
  address: string | null | undefined;
  headers: Headers;
  /** Names besides the loopback ones (ownExtraHosts()) */
  extraHosts: readonly string[];
  /** Host was already matched as one of ours (a port-proxy port host) */
  hostVerified?: boolean;
}

/** Pure: how far a request is trusted before any cookie is looked at */
export function edgeTrust(input: EdgeInput): EdgeTrust {
  const loopback = isLoopbackAddress(input.address);
  const ownHost =
    input.hostVerified ||
    isOwnHost(first(input.headers["host"]), input.extraHosts);
  if (input.signIn) {
    return loopback && ownHost && !cameThroughProxy(input.headers)
      ? "loopback"
      : "sign_in";
  }
  // With no sign-in every request is trusted, so a loopback caller must at
  // least name this server: a rebinding page names its own domain
  if (loopback) return ownHost ? "loopback" : "foreign_host";
  return "open";
}

// --- The server's own names ---

let hubHostCache: { at: number; host: string | null } | null = null;
const HUB_HOST_TTL_MS = 5_000;

/** A linked machine's hub name (link.json), cached for a few seconds */
function linkedHubHost(): string | null {
  const now = Date.now();
  if (hubHostCache && now - hubHostCache.at < HUB_HOST_TTL_MS) {
    return hubHostCache.host;
  }
  let host: string | null = null;
  try {
    const config = JSON.parse(
      fs.readFileSync(path.join(home(), "link.json"), "utf8")
    ) as { hubUrl?: unknown };
    if (typeof config.hubUrl === "string") {
      host = hostnameOf(new URL(config.hubUrl).host) || null;
    }
  } catch {
    // Not a linked machine
  }
  hubHostCache = { at: now, host };
  return host;
}

/** Pure: AGENTOS_HOSTS as host names */
export function parseHostList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((h) =>
      hostnameOf(
        h
          .trim()
          .replace(/^[a-z]+:\/\//i, "")
          .replace(/\/.*$/, "")
      )
    )
    .filter(Boolean);
}

/** This server's names besides the loopback ones */
export function ownExtraHosts(): string[] {
  const hub = linkedHubHost();
  return [...(hub ? [hub] : []), ...parseHostList(process.env.AGENTOS_HOSTS)];
}

/** How far this request is trusted at the edge (see edgeTrust) */
export function edgeTrustOf(
  req: IncomingMessage,
  signIn: boolean,
  options: { hostVerified?: boolean } = {}
): EdgeTrust {
  return edgeTrust({
    signIn,
    address: req.socket?.remoteAddress,
    headers: req.headers,
    extraHosts: ownExtraHosts(),
    hostVerified: options.hostVerified,
  });
}

export const FOREIGN_HOST_MESSAGE =
  "AgentOS doesn't answer to this address. Open it as http://localhost or http://127.0.0.1 on this machine, or add the name to AGENTOS_HOSTS.";

// --- Starting up ---

/** Pure: the listen address keeps the server on this machine */
export function isLoopbackBind(bind: string | null | undefined): boolean {
  const b = (bind ?? "").trim().toLowerCase();
  return (
    b === "localhost" ||
    b === "::1" ||
    b === "[::1]" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(b)
  );
}

export type StartDecision =
  | { start: true; warning: string | null }
  | { start: false; message: string };

/**
 * Pure: whether the server may start. One listening beyond loopback with
 * no sign-in would let anyone who can reach it run commands, so it
 * doesn't start unless a rig says so outright.
 */
export function startDecision(input: {
  /** The address it listens on; undefined is every address */
  bind: string | undefined;
  port: number;
  signIn: boolean;
  /** AGENTOS_INSECURE_NO_SIGNIN=1 */
  allowOpen: boolean;
}): StartDecision {
  if (input.signIn || isLoopbackBind(input.bind)) {
    return { start: true, warning: null };
  }
  const where = `${input.bind || "every network address"} port ${input.port}`;
  if (input.allowOpen) {
    return {
      start: true,
      warning: `> Warning: AgentOS is listening on ${where} with no sign-in (AGENTOS_INSECURE_NO_SIGNIN=1). Anyone who can reach it can run commands here.`,
    };
  }
  return {
    start: false,
    message: `> AgentOS won't start: it would listen on ${where} with no sign-in, so anyone who can reach it could run commands here. Set up sign-in (auth.json or the OIDC_* settings), or set AGENTOS_BIND=127.0.0.1 to keep it on this machine only.`,
  };
}

// --- The reverse proxy's word on who signed in ---

/** Pure: AGENTOS_TRUSTED_PROXIES as a matcher; null when unset */
export function parseTrustedProxies(
  value: string | undefined
): ((address: string) => boolean) | null {
  const entries = (value ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
  if (!entries.length) return null;
  const list = new net.BlockList();
  for (const entry of entries) {
    const [address, bits] = entry.split("/");
    const family = net.isIPv6(address) ? "ipv6" : "ipv4";
    if (!net.isIP(address)) {
      console.warn(`> AGENTOS_TRUSTED_PROXIES: "${entry}" isn't an address`);
      continue;
    }
    if (bits !== undefined) {
      const prefix = Number(bits);
      const max = family === "ipv6" ? 128 : 32;
      if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) {
        console.warn(`> AGENTOS_TRUSTED_PROXIES: "${entry}" isn't a range`);
        continue;
      }
      list.addSubnet(address, prefix, family);
    } else {
      list.addAddress(address, family);
    }
  }
  return (raw: string) => {
    const address = raw.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
    if (!net.isIP(address)) return false;
    return list.check(address, net.isIPv6(address) ? "ipv6" : "ipv4");
  };
}

/**
 * Pure: the user the front door says signed in (Remote-User), when the
 * caller may say so. With no trusted proxies configured any caller may
 * (how AgentOS has always worked).
 */
export function proxyUserFrom(
  headers: Headers,
  address: string | null | undefined,
  trusted: ((address: string) => boolean) | null
): string | null {
  const user = first(headers["remote-user"]);
  if (!user) return null;
  if (trusted && !trusted(address ?? "")) return null;
  return user;
}

let trustedCache: {
  value: string | undefined;
  match: ((address: string) => boolean) | null;
} | null = null;

/** server side: Remote-User, only from a trusted proxy when that is set */
export function proxyUser(req: IncomingMessage): string | null {
  const value = process.env.AGENTOS_TRUSTED_PROXIES;
  if (!trustedCache || trustedCache.value !== value) {
    trustedCache = { value, match: parseTrustedProxies(value) };
  }
  return proxyUserFrom(
    req.headers,
    req.socket?.remoteAddress,
    trustedCache.match
  );
}
