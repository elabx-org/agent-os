/**
 * The chat browser's rules that need nothing but data: a chat's op checked
 * and shaped, the owner's op, the pace a chat keeps, the plain words for
 * the activity list and refusals, the stored settings read back. Pure.
 */

import {
  ACTIVITY_MAX,
  ALLOW_MAX,
  MACHINES_MAX,
  BLOCKED_MAX,
  BROWSER_KEYS,
  CHAT_BROWSER_OPS,
  CHAT_RATE,
  OWNER_BROWSER_OPS,
  POINT_MAX,
  RECENT_MAX,
  RECENT_MS,
  SCROLL_DEFAULT,
  SCROLL_MAX,
  SETTINGS_DEFAULT,
  TYPE_MAX,
  URL_MAX,
  VIEWPORTS,
  type AllowEntry,
  type AskChoice,
  type BrowserActivity,
  type BrowserCode,
  type BrowserKey,
  type BrowserSettings,
  type ChatBrowserOp,
  type RecentAsk,
  type ViewportName,
} from "./types";
import { classifyHost } from "./address";

export type ChatCall =
  | { op: "open"; url: string; viewport: ViewportName | null }
  | { op: "screenshot" }
  | { op: "click"; x: number; y: number }
  | { op: "type"; text: string | null; key: BrowserKey | null }
  | {
      op: "scroll";
      direction: "up" | "down";
      amount: number;
      x: number | null;
      y: number | null;
    }
  | { op: "read" }
  | { op: "back" }
  | { op: "close" };

export type Checked<T> =
  | { ok: true; call: T }
  | { ok: false; code: BrowserCode };

const bad = { ok: false, code: "bad_request" } as const;

const point = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= POINT_MAX
    ? Math.round(v * 10) / 10
    : null;

function onlyKeys(body: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(body).every((k) => keys.includes(k));
}

const isKey = (v: unknown): v is BrowserKey =>
  typeof v === "string" && (BROWSER_KEYS as readonly string[]).includes(v);

/** A chat's body ({op, ...}) as one call, or why not */
export function checkChatCall(body: unknown): Checked<ChatCall> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad;
  const b = body as Record<string, unknown>;
  const op = b.op;
  if (
    typeof op !== "string" ||
    !(CHAT_BROWSER_OPS as readonly string[]).includes(op)
  )
    return bad;
  switch (op as ChatBrowserOp) {
    case "open": {
      if (!onlyKeys(b, ["op", "url", "viewport"])) return bad;
      if (typeof b.url !== "string" || !b.url.trim()) return bad;
      if (b.url.length > URL_MAX) return { ok: false, code: "too_long" };
      if (
        b.viewport !== undefined &&
        !(
          typeof b.viewport === "string" &&
          Object.prototype.hasOwnProperty.call(VIEWPORTS, b.viewport)
        )
      )
        return bad;
      return {
        ok: true,
        call: {
          op: "open",
          url: b.url.trim(),
          viewport: (b.viewport as ViewportName | undefined) ?? null,
        },
      };
    }
    case "click": {
      if (!onlyKeys(b, ["op", "x", "y"])) return bad;
      const x = point(b.x);
      const y = point(b.y);
      if (x === null || y === null) return bad;
      return { ok: true, call: { op: "click", x, y } };
    }
    case "type": {
      if (!onlyKeys(b, ["op", "text", "key"])) return bad;
      const text = b.text === undefined ? null : b.text;
      const key = b.key === undefined ? null : b.key;
      if (text !== null && typeof text !== "string") return bad;
      if (key !== null && !isKey(key)) return bad;
      if ((text === null || text === "") && key === null) return bad;
      if (text !== null && text.length > TYPE_MAX)
        return { ok: false, code: "too_long" };
      return {
        ok: true,
        call: { op: "type", text: text || null, key: key as BrowserKey | null },
      };
    }
    case "scroll": {
      if (!onlyKeys(b, ["op", "direction", "amount", "x", "y"])) return bad;
      if (b.direction !== "up" && b.direction !== "down") return bad;
      let amount = SCROLL_DEFAULT;
      if (b.amount !== undefined) {
        if (
          typeof b.amount !== "number" ||
          !Number.isFinite(b.amount) ||
          b.amount < 1 ||
          b.amount > SCROLL_MAX
        )
          return bad;
        amount = Math.round(b.amount);
      }
      const x = b.x === undefined ? null : point(b.x);
      const y = b.y === undefined ? null : point(b.y);
      if (
        (b.x !== undefined && x === null) ||
        (b.y !== undefined && y === null)
      )
        return bad;
      return {
        ok: true,
        call: { op: "scroll", direction: b.direction, amount, x, y },
      };
    }
    case "screenshot":
    case "read":
    case "back":
    case "close":
      if (!onlyKeys(b, ["op"])) return bad;
      return { ok: true, call: { op } as ChatCall };
  }
}

export type OwnerCall =
  | { op: "stop" }
  | { op: "takeover" }
  | { op: "handback" }
  | { op: "back" }
  | { op: "open"; url: string }
  | { op: "answer"; ask: string; choice: AskChoice }
  | { op: "click"; x: number; y: number }
  | { op: "type"; text: string }
  | { op: "key"; key: BrowserKey }
  | { op: "scroll"; direction: "up" | "down" };

/** The owner's body from the panel, or why not */
export function checkOwnerCall(body: unknown): Checked<OwnerCall> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad;
  const b = body as Record<string, unknown>;
  const op = b.op;
  if (
    typeof op !== "string" ||
    !(OWNER_BROWSER_OPS as readonly string[]).includes(op)
  )
    return bad;
  switch (op) {
    case "stop":
    case "takeover":
    case "handback":
    case "back":
      if (!onlyKeys(b, ["op"])) return bad;
      return { ok: true, call: { op } as OwnerCall };
    case "answer":
      if (!onlyKeys(b, ["op", "ask", "choice"])) return bad;
      if (typeof b.ask !== "string" || !/^ask_[0-9a-f]{8,16}$/.test(b.ask))
        return bad;
      if (b.choice !== "once" && b.choice !== "always" && b.choice !== "no")
        return bad;
      return { ok: true, call: { op, ask: b.ask, choice: b.choice } };
    case "click": {
      if (!onlyKeys(b, ["op", "x", "y"])) return bad;
      const x = point(b.x);
      const y = point(b.y);
      if (x === null || y === null) return bad;
      return { ok: true, call: { op, x, y } };
    }
    case "type":
      if (!onlyKeys(b, ["op", "text"])) return bad;
      if (typeof b.text !== "string" || !b.text) return bad;
      if (b.text.length > TYPE_MAX) return { ok: false, code: "too_long" };
      return { ok: true, call: { op, text: b.text } };
    case "key":
      if (!onlyKeys(b, ["op", "key"]) || !isKey(b.key)) return bad;
      return { ok: true, call: { op, key: b.key } };
    case "scroll":
      if (!onlyKeys(b, ["op", "direction"])) return bad;
      if (b.direction !== "up" && b.direction !== "down") return bad;
      return { ok: true, call: { op, direction: b.direction } };
    case "open": {
      if (!onlyKeys(b, ["op", "url"])) return bad;
      if (typeof b.url !== "string") return bad;
      const a = ownerAddress(b.url);
      if (!a.ok) return a;
      return { ok: true, call: { op, url: a.url } };
    }
  }
  return bad;
}

/**
 * What the owner typed in the address field, as an address: a scheme is
 * added when there is none ("localhost:5173/x" and other loopback or
 * private IP hosts get http://, any other host https://), and only http and
 * https are taken (never file:, javascript:, data:, chrome: or about:).
 * The address rules (policy.ts checkUrl) still decide where it may go
 */
export function ownerAddress(
  input: string
):
  | { ok: true; url: string }
  | { ok: false; code: "bad_url" | "scheme" | "too_long" } {
  const text = input.trim();
  if (!text) return { ok: false, code: "bad_url" };
  if (text.length > URL_MAX) return { ok: false, code: "too_long" };
  if (/[\s\u0000-\u001f\\]/.test(text)) return { ok: false, code: "bad_url" };
  let full = text;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text);
  // "localhost:5173" is a host and a port, "javascript:x" a scheme
  if (scheme && !/^[a-z][a-z0-9+.-]*:\d+(?:[/?#]|$)/i.test(text)) {
    const name = scheme[1].toLowerCase();
    if (name !== "http" && name !== "https")
      return { ok: false, code: "scheme" };
    if (!text.slice(scheme[0].length).startsWith("//"))
      return { ok: false, code: "bad_url" };
  } else {
    if (text.startsWith("/")) return { ok: false, code: "bad_url" };
    const host = /^(\[[^\]]*\]|[^/?#:]*)/.exec(text)?.[1] ?? "";
    if (!host) return { ok: false, code: "bad_url" };
    const kind = classifyHost(host.replace(/^\[|\]$/g, ""));
    const plain =
      kind === "loopback" || (kind === "private" && /^[\d.]+$|^\[/.test(host));
    full = `${plain ? "http" : "https"}://${text}`;
  }
  let url: URL;
  try {
    url = new URL(full);
  } catch {
    return { ok: false, code: "bad_url" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return { ok: false, code: "scheme" };
  if (!url.hostname) return { ok: false, code: "bad_url" };
  if (url.href.length > URL_MAX) return { ok: false, code: "too_long" };
  return { ok: true, url: url.href };
}

/** A point inside the page as it is drawn, in CSS pixels */
export function onPage(x: number, y: number, viewport: ViewportName): boolean {
  const v = VIEWPORTS[viewport];
  return x < v.w && y < v.h;
}

// ---------- pace ----------

/** Times of a chat's recent calls, by kind */
export interface Pace {
  all: number[];
  shots: number[];
  opens: number[];
  reads: number[];
}

export const newPace = (): Pace => ({
  all: [],
  shots: [],
  opens: [],
  reads: [],
});

const within = (list: number[], now: number, ms: number) =>
  list.filter((t) => now - t < ms);

/**
 * Whether this call may go now, and the pace after it. One second's burst,
 * a minute's total, and screenshots, opens and reads on their own counts
 */
export function takePace(
  pace: Pace,
  op: ChatBrowserOp,
  now: number
): { ok: true; pace: Pace } | { ok: false; code: "rate" | "shots_rate" } {
  const all = within(pace.all, now, 60_000);
  const lastSecond = all.filter((t) => now - t < 1000).length;
  if (lastSecond >= CHAT_RATE.burst || all.length >= CHAT_RATE.perMinute)
    return { ok: false, code: "rate" };
  // Past the burst, four a second on average over the last two seconds
  const lastTwo = all.filter((t) => now - t < 2000).length;
  if (lastTwo >= CHAT_RATE.perSecond * 2 && lastSecond >= CHAT_RATE.perSecond)
    return { ok: false, code: "rate" };
  const shots = within(pace.shots, now, 60_000);
  const opens = within(pace.opens, now, 60_000);
  const reads = within(pace.reads, now, 60_000);
  if (op === "screenshot" && shots.length >= CHAT_RATE.shotsPerMinute)
    return { ok: false, code: "shots_rate" };
  if (op === "open" && opens.length >= CHAT_RATE.opensPerMinute)
    return { ok: false, code: "rate" };
  if (op === "read" && reads.length >= CHAT_RATE.readsPerMinute)
    return { ok: false, code: "rate" };
  return {
    ok: true,
    pace: {
      all: [...all, now],
      shots: op === "screenshot" ? [...shots, now] : shots,
      opens: op === "open" ? [...opens, now] : opens,
      reads: op === "read" ? [...reads, now] : reads,
    },
  };
}

// ---------- words ----------

/** An address for the screen: no scheme, no trailing slash, shortened */
export function shortUrl(raw: string | null | undefined, max = 80): string {
  if (!raw) return "";
  let text = raw;
  try {
    const url = new URL(raw);
    if (url.protocol === "http:" || url.protocol === "https:")
      text = `${url.host}${url.pathname === "/" ? "" : url.pathname}${url.search}`;
  } catch {
    // as it is
  }
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Text the chat typed, for the owner's list: one line, short */
function quoted(text: string, max = 40): string {
  const one = text.replace(/\s+/g, " ").trim();
  return `“${one.length > max ? `${one.slice(0, max - 1)}…` : one}”`;
}

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** One line for the activity list, for what the chat (or owner) did */
export function activityLine(
  call: ChatCall | OwnerCall,
  extra: { url?: string | null; chars?: number } = {}
): Pick<BrowserActivity, "text" | "detail"> {
  switch (call.op) {
    case "open":
      return { text: "Opened", detail: shortUrl(extra.url ?? call.url) };
    case "screenshot":
      return { text: "Took a screenshot", detail: shortUrl(extra.url) };
    case "click":
      return {
        text: `Clicked at ${Math.round(call.x)}, ${Math.round(call.y)}`,
      };
    case "type":
      if ("key" in call && call.key && !call.text)
        return { text: `Pressed ${call.key}` };
      return {
        text: `Typed ${quoted(call.text ?? "")}${
          "key" in call && call.key ? `, then ${call.key}` : ""
        }`,
      };
    case "key":
      return { text: `Pressed ${call.key}` };
    case "scroll":
      return { text: `Scrolled ${call.direction}` };
    case "read":
      return {
        text: "Read the page",
        detail:
          extra.chars === undefined
            ? undefined
            : plural(extra.chars, "character", "characters"),
      };
    case "back":
      return { text: "Went back", detail: shortUrl(extra.url) };
    case "close":
    case "stop":
      return { text: "Closed the browser" };
    case "takeover":
      return { text: "You took over" };
    case "handback":
      return { text: "You handed it back" };
    case "answer":
      return {
        text:
          call.choice === "no"
            ? "You said no"
            : call.choice === "once"
              ? "You allowed it once"
              : "You allowed it always for this project",
      };
  }
}

/** Newest last, at most ACTIVITY_MAX */
export function pushActivity(
  list: readonly BrowserActivity[],
  item: BrowserActivity
): BrowserActivity[] {
  const next = [...list, item];
  return next.length > ACTIVITY_MAX ? next.slice(-ACTIVITY_MAX) : next;
}

/** A refused request counted by host, newest first, at most BLOCKED_MAX */
export function countBlocked(
  list: readonly { host: string; count: number }[],
  host: string
): { host: string; count: number }[] {
  const was = list.find((b) => b.host === host);
  const rest = list.filter((b) => b.host !== host);
  return [{ host, count: (was?.count ?? 0) + 1 }, ...rest].slice(
    0,
    BLOCKED_MAX
  );
}

/** What a refusal says to the chat, in a sentence it can act on */
export function refusalText(
  code: BrowserCode,
  p: { host?: string; most?: number; retryS?: number } = {}
): string {
  const host = p.host ?? "that site";
  switch (code) {
    case "not_found":
      return "The browser is off in AgentOS. The owner can turn it on in Settings, Labs.";
    case "chats_off":
      return "The owner hasn't let chats use a browser on this server (Settings, Browser).";
    case "no_engine":
      return "No browser is set up on this server. The owner sets one in Settings, Browser.";
    case "engine_failed":
      return "The browser didn't start. The owner can check it in Settings, Browser.";
    case "most":
      return `${plural(p.most ?? 0, "browser is", "browsers are")} open on this server already, the most it allows. Try again when one closes.`;
    case "not_open":
      return "This chat has no browser open. Call browser_open first.";
    case "bad_request":
      return "That call isn't right. Check the tool's fields.";
    case "bad_url":
      return "That isn't an address the browser can open.";
    case "scheme":
      return "Only http and https addresses open. Files, data: and browser pages never do.";
    case "userinfo":
      return "Addresses with a user name or password in them don't open.";
    case "port_refused":
      return "That port is AgentOS itself, or one it never opens. Use your own dev server's port.";
    case "not_yours":
      return "Only this project's own dev servers open on localhost. Start yours, then open its address (list_servers shows them).";
    case "blocked_address":
      return `${host} points somewhere the browser never goes (a link-local, metadata or reserved address).`;
    case "private":
      return `${host} is on a private network. Only the owner can allow it, in Settings, Browser.`;
    case "not_listed":
      return `${host} isn't on the owner's allowed list.`;
    case "not_here":
      return `${host} doesn't open in the browser on this machine. Here it opens only this chat's own dev servers (http://localhost:<port>). Tell the user if you need another site.`;
    case "asked":
      return `The owner hasn't allowed ${host} yet, so the browser stopped and asked them. Wait for their answer, then call browser_open again.`;
    case "declined":
      return `The owner said no to ${host}. Don't try it again in this chat.`;
    case "owner_driving":
      return "The owner has taken over the browser. Wait until they hand it back.";
    case "rate":
      return `Too many browser calls. Wait ${p.retryS ?? 2} seconds.`;
    case "shots_rate":
      return "At most 12 screenshots a minute. Wait a little.";
    case "too_long":
      return `Too long: at most ${TYPE_MAX} characters to type, ${URL_MAX} in an address.`;
    case "off_screen":
      return "That point is outside the page. Use the points from browser_screenshot.";
    case "nav_failed":
      return `The page didn't load (${host}).`;
    case "timeout":
      return "The page took too long. It may still be loading: take a screenshot.";
    case "failed":
      return "It didn't work. Try again.";
  }
}

/**
 * Why the owner's own address (the field while they drive) didn't open, in
 * words for them. Only what the chat could open without asking opens; a
 * site that would be asked about is never asked about, nor allowed, here
 */
export function ownerRefusalText(
  code: BrowserCode,
  p: { host?: string; asks?: boolean } = {}
): string {
  switch (code) {
    case "asked":
    case "private":
    case "not_listed":
      return p.asks === false
        ? "Here only this chat's own dev servers open."
        : "That site isn't on your allowed list. Add it in Settings, Browser.";
    case "not_yours":
      return "On localhost only this chat's own dev servers open, and that port isn't one of them.";
    case "port_refused":
      return "That port is AgentOS itself, or one the browser never opens.";
    case "scheme":
      return "Only http and https addresses open.";
    case "too_long":
      return `That address is too long: at most ${URL_MAX} characters.`;
    case "failed":
      return "It didn't open. Try again.";
    default:
      return refusalText(code, p);
  }
}

// ---------- stored settings ----------

function cleanAllow(v: unknown): AllowEntry[] {
  if (!Array.isArray(v)) return [];
  const out: AllowEntry[] = [];
  for (const e of v) {
    if (!e || typeof e !== "object") continue;
    const { host, projectId, at } = e as Record<string, unknown>;
    if (typeof host !== "string" || !/^[a-z0-9.:-]{1,253}$/.test(host))
      continue;
    if (projectId !== null && typeof projectId !== "string") continue;
    if (out.some((o) => o.host === host && o.projectId === (projectId ?? null)))
      continue;
    out.push({
      host,
      projectId: (projectId as string | null) ?? null,
      at: typeof at === "number" && Number.isFinite(at) ? at : 0,
    });
    if (out.length >= ALLOW_MAX) break;
  }
  return out;
}

const ANSWERS = ["once", "always", "no", "timeout"] as const;

/** Past asks younger than a week, newest first, at most RECENT_MAX */
export function cleanRecent(v: unknown, now: number): RecentAsk[] {
  if (!Array.isArray(v)) return [];
  const out: RecentAsk[] = [];
  for (const e of v) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    if (
      typeof r.host !== "string" ||
      typeof r.sessionId !== "string" ||
      typeof r.title !== "string" ||
      typeof r.at !== "number" ||
      !(ANSWERS as readonly unknown[]).includes(r.answer)
    )
      continue;
    if (now - r.at > RECENT_MS || r.at > now + 60_000) continue;
    out.push({
      host: r.host.slice(0, 253),
      sessionId: r.sessionId.slice(0, 100),
      title: r.title.slice(0, 60),
      answer: r.answer as RecentAsk["answer"],
      at: r.at,
    });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, RECENT_MAX);
}

/** The stored value as settings: anything off or odd is the default */
export function settingsOf(v: unknown, now: number): BrowserSettings {
  if (!v || typeof v !== "object" || Array.isArray(v))
    return { ...SETTINGS_DEFAULT, allow: [], recent: [], machines: [] };
  const o = v as Record<string, unknown>;
  return {
    on: o.on === true,
    chromePath:
      typeof o.chromePath === "string" &&
      o.chromePath.startsWith("/") &&
      o.chromePath.length <= 1024
        ? o.chromePath
        : null,
    noSandbox: o.noSandbox === true,
    allow: cleanAllow(o.allow),
    recent: cleanRecent(o.recent, now),
    machines: cleanMachines(o.machines),
  };
}

const MACHINE_ID = /^m_[0-9a-f]{12}$/;

/** Machine ids, each once, at most MACHINES_MAX */
export function cleanMachines(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const id of v)
    if (typeof id === "string" && MACHINE_ID.test(id) && !out.includes(id))
      out.push(id);
  return out.slice(0, MACHINES_MAX);
}

/** The list with this machine on or off */
export function withMachine(
  machines: readonly string[],
  id: string,
  on: boolean
): string[] {
  const rest = machines.filter((m) => m !== id);
  return on ? cleanMachines([...rest, id]) : rest;
}

/** The list with this host for this project added (once), or removed */
export function withAllowed(
  allow: readonly AllowEntry[],
  entry: { host: string; projectId: string | null },
  add: boolean,
  now: number
): AllowEntry[] {
  const rest = allow.filter(
    (e) => !(e.host === entry.host && e.projectId === entry.projectId)
  );
  if (!add) return rest;
  return [...rest, { ...entry, at: now }].slice(-ALLOW_MAX);
}

/** A name for a chat on the owner's screen */
export function cleanTitle(name: string | null | undefined): string {
  const one = (name ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return one.length > 60 ? `${one.slice(0, 59)}…` : one || "A chat";
}
