/**
 * What a session on the hub may ask of a linked machine when the owner
 * has "Let sessions on this server use it" on for that machine, but not
 * "Also let sessions open a terminal and read files there". The same
 * short list as AgentOS's session tools need: list projects and sessions,
 * start a Claude session, read it, message it, answer its question,
 * interrupt or stop it, and read what the machine can do.
 *
 * Checked on both sides of the link: the hub before it forwards
 * (lib/link/server.ts) and the machine when a forwarded call arrives
 * (lib/link/client.ts forwardedAs), so an older hub can't widen it for a
 * call that says it is an agent's. The machine takes the hub's word on
 * which calls are the user's browser, so a hub that lies isn't held.
 * Pure, no imports: the machine's link client uses it too.
 */

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const session = (rest: string) => new RegExp(`^/api/sessions/${ID}/${rest}$`);

export interface AgentRoute {
  method: "GET" | "POST";
  /** Matched against the whole pathname, which may only hold [A-Za-z0-9_-/] */
  path: RegExp;
  /** Query keys kept; every other key is dropped */
  query?: string[];
  /** Why a session's tools need it */
  why: string;
}

export const AGENT_ROUTES: readonly AgentRoute[] = [
  {
    method: "GET",
    path: /^\/api\/projects$/,
    why: "list_projects, and finding the project a session starts in",
  },
  {
    method: "GET",
    path: /^\/api\/sessions$/,
    query: ["settled"],
    why: "list_sessions, and finding a session by name",
  },
  {
    method: "POST",
    path: /^\/api\/sessions$/,
    why: "start_session: a Claude session in one of its projects that asks first",
  },
  {
    method: "GET",
    path: /^\/api\/tmux-sessions$/,
    why: "which sessions are running",
  },
  {
    method: "GET",
    path: session("reply-context"),
    why: "read_session and wait_for_session: its last message",
  },
  {
    method: "GET",
    path: session("prompt"),
    why: "the question on its screen, if any",
  },
  {
    method: "GET",
    path: session("preview"),
    why: "read_session: the end of its screen",
  },
  {
    method: "POST",
    path: session("send-keys"),
    why: "send_message: plain text with Enter",
  },
  {
    method: "POST",
    path: session("prompt"),
    why: "answer_prompt: pick an option of its question",
  },
  {
    method: "POST",
    path: session("interrupt"),
    why: "interrupt_session",
  },
  {
    method: "POST",
    path: session("stop"),
    why: "stop_session",
  },
  {
    method: "GET",
    path: /^\/api\/abilities$/,
    why: "what the machine can do and the owner's note about it",
  },
];

/** Only plain path segments: no %, dots, empty segments or a trailing slash */
const PLAIN_PATH = /^\/api(?:\/[A-Za-z0-9_-]+)+$/;
const QUERY_VALUE = /^[\w.:-]{0,200}$/;
const MAX_PATH = 2048;

export type AgentAsk = { ok: true; path: string } | { ok: false };

/**
 * Whether a session may ask this of a machine, and the exact path to ask:
 * the pathname as given and only the route's query keys. Anything odd
 * (encoding, dot segments, double slashes, a fragment, another case, a
 * method in lower case) is refused rather than tidied up.
 */
export function agentRoute(method: unknown, rawPath: unknown): AgentAsk {
  if (typeof method !== "string" || typeof rawPath !== "string") {
    return { ok: false };
  }
  if (rawPath.length > MAX_PATH || rawPath.includes("#")) return { ok: false };
  const mark = rawPath.indexOf("?");
  const pathname = mark < 0 ? rawPath : rawPath.slice(0, mark);
  const search = mark < 0 ? "" : rawPath.slice(mark + 1);
  if (!PLAIN_PATH.test(pathname)) return { ok: false };
  const route = AGENT_ROUTES.find(
    (r) => r.method === method && r.path.test(pathname)
  );
  if (!route) return { ok: false };
  const kept = new URLSearchParams();
  if (search && route.query?.length) {
    let given: URLSearchParams;
    try {
      given = new URLSearchParams(search);
    } catch {
      return { ok: false };
    }
    for (const key of route.query) {
      const value = given.get(key);
      if (value !== null && QUERY_VALUE.test(value)) kept.set(key, value);
    }
  }
  const query = kept.toString();
  return { ok: true, path: query ? `${pathname}?${query}` : pathname };
}

/** Who a limited call says it is, for the machine's session routes */
export const ORIGIN_HEADER = "x-agentos-origin";
export const FROM_MACHINE = "x-agentos-from-machine";
const FROM_VALUE = /^(hub|m_[0-9a-f]{12})$/;

/**
 * Marks a limited call as an agent's from another machine, so the
 * machine's own routes apply their rules for that too
 * (lib/from-machine-rules.ts: Claude sessions that ask first, plain text).
 * A relay from another machine keeps its own id.
 */
export function markAgent<V>(
  headers: Record<string, V>
): Record<string, V | string> {
  const out: Record<string, V | string> = {};
  for (const [key, value] of Object.entries(headers)) {
    out[key.toLowerCase()] = value;
  }
  out[ORIGIN_HEADER] = "agent";
  const from = out[FROM_MACHINE];
  out[FROM_MACHINE] =
    typeof from === "string" && FROM_VALUE.test(from) ? from : "hub";
  return out;
}

/** The owner's second switch, as the UI names it */
export const RAW_SWITCH_LABEL =
  "Also let sessions open a terminal and read files there";

export const AGENT_LIMITED_CODE = "machine_agent_limited";

/** What a session is told when the short list doesn't cover its call */
export const AGENT_LIMITED = {
  error: `Sessions on this server can only list, start, read and message sessions on that machine and read what it can do. Anything else, such as opening a terminal or reading or changing files there, needs its owner to turn on "${RAW_SWITCH_LABEL}" for that machine in AgentOS: Settings, Machines. Tell the user instead of retrying.`,
  code: AGENT_LIMITED_CODE,
  needs: "agentsRaw",
  /** The page's own calls retry this after fetching a fresh proof cookie */
  reason: "no_proof",
};
