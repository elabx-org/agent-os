/**
 * Claude's plan usage (Anthropic's OAuth usage endpoint), moved out of
 * app/api/claude-usage/route.ts so the route and the Limited detector share
 * one cache: on globalThis (server.ts and Next's bundle load separate
 * copies), at least 60s between real requests, and one 429 backoff. The
 * last good answer is kept in $AGENT_OS_HOME/usage-cache.json, so a restart
 * or a 429 still has figures to show.
 *
 * Claude Code's sign-in is only ever read here, never renewed: redeeming its
 * refresh token (or writing .credentials.json) can race Claude Code doing the
 * same and sign it out. When the access token stops working, this waits for
 * Claude Code to renew it, which it does the next time a Claude chat runs.
 */

import fs from "fs";
import os from "os";
import path from "path";

export interface UsageBlock {
  /** Percent used */
  utilization: number | null;
  /** ISO time */
  resets_at: string | null;
}

export interface ExtraUsage {
  is_enabled: boolean;
  utilization: number | null;
  used_credits: number | null;
  monthly_limit: number | null;
}

export interface UsageResponse {
  five_hour: UsageBlock;
  seven_day: UsageBlock;
  seven_day_sonnet: UsageBlock | null;
  seven_day_opus: UsageBlock | null;
  extra_usage: ExtraUsage;
  plan: string;
  /** The last good figures, served during a 429 backoff or an error */
  stale?: true;
  /** Claude's sign-in has run out: waiting for Claude Code to renew it */
  signIn?: "waiting";
}

/** What GET /api/claude-usage answers, with its HTTP status */
export type UsageResult =
  | { status: 200; data: UsageResponse }
  | { status: number; error: string; signIn?: "waiting" };

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
/** The usage API refused the token: Claude Code has to renew its sign-in */
export const SIGN_IN_WAITING = "Waiting for Claude Code to renew its sign-in";
/** At least this long between real requests, whatever they answered */
const MIN_INTERVAL = 60_000;
// Anthropic limits this endpoint per account, and Claude Code's own /usage
// shares the limit: after a 429, wait this long (or Retry-After) before asking again
const BACKOFF = 5 * 60_000;
// An hour old is still useful; older could show a window that has reset
const STALE_MAX = 60 * 60_000;
// A refused token is sent again (a read, never a renewal) after this long:
// one refusal of a good token mustn't hide the meters until Claude Code next
// renews. A token that changed is tried at once.
const RETRY_REFUSED = 20 * 60_000;

const TIER_MAP: Record<string, string> = {
  default_claude_pro: "Pro",
  default_claude_max_5x: "Max 5x",
  default_claude_max_20x: "Max 20x",
};

export interface UsageClientOptions {
  fetch?: typeof fetch;
  credentialsPath?: string;
  cacheFile?: string;
  now?: () => number;
}

/** What is read from Claude's credentials; the refresh token never is */
interface Credentials {
  accessToken: string;
  rateLimitTier: string;
}

interface Cached {
  data: UsageResponse;
  timestamp: number;
}

/** One cache, backoff and request gate (the shared one is on globalThis) */
export function createUsageClient(options: UsageClientOptions = {}) {
  const doFetch = options.fetch ?? ((...args) => fetch(...args));
  const now = options.now ?? Date.now;
  const credentialsPath =
    options.credentialsPath ??
    path.join(process.env.HOME || "/config", ".claude", ".credentials.json");
  const cacheFile =
    options.cacheFile ??
    path.join(
      process.env.AGENT_OS_HOME || path.join(os.homedir(), ".agent-os"),
      "usage-cache.json"
    );

  let cache: Cached | null = readCache();
  let backoffUntil = 0;
  let lastAttempt = 0;
  /** What the last real request failed with, served until the next one */
  let lastError: { error: string; status: number; signIn?: "waiting" } | null =
    null;
  /** The access token the usage API refused, and when: not sent again soon */
  let refused: { token: string; at: number } | null = null;
  let inflight: Promise<UsageResult> | null = null;

  function readCache(): Cached | null {
    try {
      const stored = JSON.parse(fs.readFileSync(cacheFile, "utf-8"));
      return stored?.data && typeof stored.timestamp === "number"
        ? stored
        : null;
    } catch {
      return null;
    }
  }

  function writeCache() {
    try {
      fs.writeFileSync(cacheFile, JSON.stringify(cache));
    } catch {
      // non-fatal: the in-memory copy still serves
    }
  }

  /** The last good figures, marked stale, or the error if there are none */
  function lastGood(
    error: string,
    status: number,
    signIn?: "waiting"
  ): UsageResult {
    if (cache && now() - cache.timestamp < STALE_MAX)
      return {
        status: 200,
        data: { ...cache.data, stale: true, ...(signIn && { signIn }) },
      };
    return signIn ? { status, error, signIn } : { status, error };
  }

  function readCredentials(): Credentials | null {
    try {
      const data = JSON.parse(fs.readFileSync(credentialsPath, "utf-8"));
      const oauth = data?.claudeAiOauth;
      if (!oauth?.accessToken) return null;
      return {
        accessToken: oauth.accessToken,
        rateLimitTier: oauth.rateLimitTier || "",
      };
    } catch {
      return null;
    }
  }

  function fetchUsage(token: string) {
    return doFetch(USAGE_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        Accept: "application/json",
      },
    });
  }

  function failed(
    error: string,
    status: number,
    signIn?: "waiting"
  ): UsageResult {
    lastError = signIn ? { error, status, signIn } : { error, status };
    return lastGood(error, status, signIn);
  }

  /** The sign-in ran out; Claude Code renews it, not AgentOS */
  const waiting = () => failed(SIGN_IN_WAITING, 503, "waiting");

  async function request(creds: Credentials): Promise<UsageResult> {
    lastAttempt = now();
    lastError = null;
    try {
      const res = await fetchUsage(creds.accessToken);

      // Expired or revoked: never renewed here (see the top of the file)
      if (res.status === 401) {
        refused = { token: creds.accessToken, at: now() };
        return waiting();
      }

      if (!res.ok) {
        if (res.status === 429) {
          const retryAfter = Number(res.headers.get("retry-after")) * 1000;
          backoffUntil = now() + (retryAfter > 0 ? retryAfter : BACKOFF);
        }
        return failed(`Anthropic API error: ${res.status}`, res.status);
      }

      const raw = await res.json();
      const plan =
        TIER_MAP[creds.rateLimitTier] || creds.rateLimitTier || "Unknown";
      const data: UsageResponse = {
        five_hour: raw.five_hour || { utilization: null, resets_at: null },
        seven_day: raw.seven_day || { utilization: null, resets_at: null },
        seven_day_sonnet: raw.seven_day_sonnet || null,
        seven_day_opus: raw.seven_day_opus || null,
        extra_usage: raw.extra_usage || {
          is_enabled: false,
          utilization: null,
          used_credits: null,
          monthly_limit: null,
        },
        plan,
      };
      cache = { data, timestamp: now() };
      writeCache();
      return { status: 200, data };
    } catch {
      return failed("Usage request failed", 502);
    }
  }

  return {
    /** The usage, from the cache when fresh; never more than once a minute */
    async get(): Promise<UsageResult> {
      if (cache && now() - cache.timestamp < MIN_INTERVAL) {
        return { status: 200, data: cache.data };
      }
      if (now() < backoffUntil) {
        return lastGood("Anthropic API error: 429", 429);
      }
      if (inflight) return inflight;
      if (now() - lastAttempt < MIN_INTERVAL) {
        // Asked under a minute ago and it failed: the same answer again
        if (lastError)
          return lastGood(lastError.error, lastError.status, lastError.signIn);
        if (cache) return { status: 200, data: cache.data };
      }

      const creds = readCredentials();
      if (!creds) {
        return { status: 404, error: "No Claude credentials found" };
      }
      // Still the token that was refused, lately: Claude Code hasn't renewed it
      if (
        refused &&
        creds.accessToken === refused.token &&
        now() - refused.at < RETRY_REFUSED
      )
        return waiting();
      inflight = request(creds).finally(() => {
        inflight = null;
      });
      return inflight;
    },

    /** The last good figures without asking (null when none) */
    cached(): UsageResponse | null {
      return cache ? cache.data : null;
    },
  };
}

export type UsageClient = ReturnType<typeof createUsageClient>;

// On globalThis: server.ts (the detector) and the route (Next's bundle) load
// separate copies of this module
const shared = globalThis as unknown as {
  __agentosUsage?: UsageClient;
  __agentosAccountUsage?: Map<string, { dir: string; client: UsageClient }>;
};

/**
 * Another AI account (Labs' "Several AI accounts", lib/ai-accounts): its
 * config folder holds its own sign-in, read exactly as the default's is
 * (the same client, another path), with a cache file of its own
 */
export interface UsageAccount {
  id: string;
  dir: string;
}

/** An account's cache file beside the default's usage-cache.json */
export function accountCacheFile(id: string): string {
  return path.join(
    process.env.AGENT_OS_HOME || path.join(os.homedir(), ".agent-os"),
    `usage-cache-${id}.json`
  );
}

function client(account?: UsageAccount | null): UsageClient {
  if (!account) {
    shared.__agentosUsage ??= createUsageClient();
    return shared.__agentosUsage;
  }
  const clients = (shared.__agentosAccountUsage ??= new Map());
  const known = clients.get(account.id);
  if (known && known.dir === account.dir) return known.client;
  const made = createUsageClient({
    credentialsPath: path.join(account.dir, ".credentials.json"),
    cacheFile: accountCacheFile(account.id),
  });
  clients.set(account.id, { dir: account.dir, client: made });
  return made;
}

/**
 * The usage, from the cache when fresh; never more than once a minute.
 * `account`: another AI account's; left out, the default's
 */
export async function getClaudeUsage(
  account?: UsageAccount | null
): Promise<UsageResult> {
  return client(account).get();
}

/** The last good figures without asking (null when none), for the detector */
export function cachedClaudeUsage(
  account?: UsageAccount | null
): UsageResponse | null {
  return client(account).cached();
}
