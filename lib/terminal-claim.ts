/**
 * Which terminal sizes a tmux window (window-size latest). tmux gives the
 * window the size of the client that last attached, resized, typed, sent a
 * mouse event or got a SIGWINCH; a client that is only looked at never
 * takes it back. So after the phone was used, a desktop showing the same
 * session kept the phone's width (Claude wrapping at ~53 columns on a
 * 243-column screen) until something was typed there.
 *
 * Two fixes in server.ts. A terminal nobody sees (its page hidden, its
 * socket gone) has its tmux client set to ignore-size, so the window goes
 * back to the clients in use. And the server keeps, per PTY, when its tmux
 * client last did one of those things: a terminal the user turns to (the
 * page shown, the window focused, a click or touch on it) asks to claim
 * the window, and the server only signals its tmux client when another PTY
 * was active since (a claim redraws the whole screen).
 */

export interface ClaimTracker {
  /** This PTY's tmux client just became tmux's latest (typed, resized, attached) */
  active(id: string): void;
  /** Whether another PTY's client was active since this one last was */
  needsClaim(id: string): boolean;
  forget(id: string): void;
}

export function createClaimTracker(): ClaimTracker {
  let tick = 0;
  const last = new Map<string, number>();
  return {
    active(id) {
      last.set(id, ++tick);
    },
    needsClaim(id) {
      const mine = last.get(id);
      if (mine === undefined) return true;
      for (const [other, at] of last) {
        if (other !== id && at > mine) return true;
      }
      return false;
    },
    forget(id) {
      last.delete(id);
    },
  };
}

/**
 * Input a person typed, not the terminal's own answer to a query (device
 * attributes, a cursor report, focus in/out, a colour or DCS reply), which
 * a page out of sight can send too: only typing says the page is in use.
 */
export function typedByUser(data: unknown): boolean {
  if (typeof data !== "string" || !data) return false;
  if (data.startsWith("\x1b]") || data.startsWith("\x1bP")) return false;
  return !/^\x1b\[[?>=]?[\d;]*[cnRIO]$/.test(data);
}

/** The largest terminal anyone runs; beyond it a size is garbage */
export const MAX_TERMINAL_COLS = 1000;
export const MAX_TERMINAL_ROWS = 500;
/** As lib/terminal-size.ts: under this the terminal was hidden or mid-layout */
const MIN_COLS = 20;
const MIN_ROWS = 2;

/** A size the server may give a PTY: whole numbers in a usable range */
export function plausibleSize(
  cols: unknown,
  rows: unknown
): { cols: number; rows: number } | null {
  if (typeof cols !== "number" || typeof rows !== "number") return null;
  if (!Number.isInteger(cols) || !Number.isInteger(rows)) return null;
  if (cols < MIN_COLS || cols > MAX_TERMINAL_COLS) return null;
  if (rows < MIN_ROWS || rows > MAX_TERMINAL_ROWS) return null;
  return { cols, rows };
}

/** The size a terminal asked for on its socket's URL (?cols=&rows=), if usable */
export function sizeFromQuery(query: {
  cols?: string | string[];
  rows?: string | string[];
}): { cols: number; rows: number } | null {
  const one = (v: string | string[] | undefined) =>
    typeof v === "string" && /^\d{1,4}$/.test(v) ? Number(v) : NaN;
  return plausibleSize(one(query.cols), one(query.rows));
}

/** Which app a terminal's socket came from, for the size log */
export function clientKind(userAgent: string | undefined): string {
  const ua = userAgent || "";
  if (ua.includes("AgentOSiOS/")) return "ios-app";
  if (ua.includes("AgentOSMac/")) return "mac-app";
  if (/iPhone|iPod/.test(ua)) return "iphone";
  if (/iPad/.test(ua)) return "ipad";
  if (/Android/.test(ua)) return "android";
  return ua ? "desktop" : "unknown";
}

export type SizeEventKind =
  | "open"
  | "reattach"
  | "resize"
  | "claim"
  | "claim-skipped"
  | "refused"
  | "hidden"
  | "release"
  | "restore"
  | "detach"
  | "exit";

export interface SizeEvent {
  at: string;
  pty: string;
  event: SizeEventKind;
  client: string;
  cols?: number;
  rows?: number;
  /** The page said it was on screen (or not); absent when it didn't say */
  shown?: boolean;
}

export const SIZE_LOG_MAX = 200;

// On globalThis: server.ts writes it, the route (Next's bundle) reads it
const shared = globalThis as unknown as { __agentosSizeLog?: SizeEvent[] };

/** Terminal sizes, attaches and detaches, newest last; no terminal content */
export function logSizeEvent(event: Omit<SizeEvent, "at">, now = new Date()) {
  const log = (shared.__agentosSizeLog ??= []);
  log.push({ at: now.toISOString(), ...event });
  if (log.length > SIZE_LOG_MAX) log.splice(0, log.length - SIZE_LOG_MAX);
}

export function sizeLog(): SizeEvent[] {
  return [...(shared.__agentosSizeLog ?? [])];
}
