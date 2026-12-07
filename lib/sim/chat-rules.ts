/**
 * The rules for a chat's use of a simulator, pure: its call checked field
 * by field, the limits it can't raise (counted per chat and Mac), the time
 * it may hold the screen with nobody watching, points to the helper's
 * 0..65535 and the only input a chat gets (atomic tap, swipe, press and
 * type: nothing held across calls). Every time is passed in.
 */
import { firstUnmappable } from "./keymap";
import { MARK_MS_MAX, type SimMarkMsg } from "./protocol";
import {
  APP_PATH_RE,
  CHAT_ACTIONS_PER_MIN,
  CHAT_ACTIONS_PER_S,
  CHAT_CHARS_PER_MIN,
  CHAT_DEVICE_MAX,
  CHAT_INSTALLS_PER_HOUR,
  CHAT_OPS,
  CHAT_POINT_MAX,
  CHAT_POSES,
  CHAT_SHOTS_PER_MIN,
  CHAT_STARTS_PER_HOUR,
  CHAT_SWIPE_MS_DEFAULT,
  CHAT_SWIPE_MS_MAX,
  CHAT_SWIPE_MS_MIN,
  CHAT_TEXT_MAX,
  CHAT_UNWATCHED_MAX_MS,
  CHAT_UNWATCHED_RESET_MS,
  isBundleId,
  type ChatArgs,
  type ChatCode,
  type ChatOp,
} from "./chat-types";

const CMD_ID = /^cmd_[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** Bidi marks and isolates, zero-width and line separators */
const INVISIBLE =
  /[\u200b-\u200f\u202a-\u202e\u2028\u2029\u2066-\u2069\ufeff]/g;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const isChatOp = (v: unknown): v is ChatOp =>
  typeof v === "string" && (CHAT_OPS as readonly string[]).includes(v);

/** A session's name as words a bar can show: no controls or bidi, ≤60 */
export function cleanTitle(s: unknown): string {
  if (typeof s !== "string") return "A chat";
  const t = s
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(INVISIBLE, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(t);
  if (chars.length <= 60) return t || "A chat";
  // Too long: cut at a word where there is one, and say it was cut
  const head = chars.slice(0, 59).join("");
  const space = head.lastIndexOf(" ");
  return `${(space >= 30 ? head.slice(0, space) : head).trim()}…`;
}

/** A device name or app name from outside, as plain words: ≤ max characters */
export function cleanName(s: unknown, max = 60): string {
  if (typeof s !== "string") return "";
  return Array.from(
    s
      .normalize("NFC")
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
      .replace(INVISIBLE, "")
      .replace(/\s+/g, " ")
      .trim()
  )
    .slice(0, max)
    .join("")
    .trim();
}

const point = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= CHAT_POINT_MAX
    ? Math.round(v * 10) / 10
    : null;

/** A kept path that is an app folder: relative, plain parts, ends .app */
export function isAppPath(p: unknown): p is string {
  if (typeof p !== "string" || p.length < 5 || p.length > 300) return false;
  if (p.includes("\0") || p.startsWith("/") || p.includes("\\")) return false;
  if (CONTROL.test(p)) return false;
  const parts = p.split("/");
  if (parts.some((x) => x === "" || x === "." || x === "..")) return false;
  return APP_PATH_RE.test(p);
}

export type ArgsCheck =
  | { args: ChatArgs }
  | {
      code: Extract<
        ChatCode,
        "bad_request" | "too_long" | "unmappable" | "bad_bundle"
      >;
    };

const NEEDS: Record<ChatOp, readonly (keyof ChatArgs)[]> = {
  list: [],
  start: ["device"],
  stop: ["device"],
  screenshot: ["device"],
  tap: ["device", "x", "y"],
  swipe: ["device", "x", "y", "toX", "toY"],
  button: ["device", "button"],
  type: ["device", "text"],
  install: ["device"],
  open: ["device", "bundleId"],
  pose: ["device", "pose"],
  rotate: ["device", "direction"],
};

const MAY: Record<ChatOp, readonly (keyof ChatArgs)[]> = {
  list: [],
  start: [],
  stop: [],
  screenshot: [],
  tap: [],
  swipe: ["durationMs"],
  button: [],
  type: [],
  install: ["run", "app", "install"],
  open: [],
  pose: [],
  rotate: [],
};

/**
 * One call's fields, every one checked; anything unknown, missing or out
 * of range refuses the whole call. side "hub": the chat's call (run and
 * app for install); "mac": the hub's call (install's checked item)
 */
export function parseChatArgs(
  op: ChatOp,
  body: unknown,
  side: "hub" | "mac"
): ArgsCheck {
  const bad = { code: "bad_request" } as const;
  if (!isObj(body)) return bad;
  const allowed = new Set<string>([...NEEDS[op], ...MAY[op]]);
  const out: ChatArgs = {};
  for (const [k, v] of Object.entries(body)) {
    if (!allowed.has(k)) return bad;
    switch (k) {
      case "device":
        if (
          typeof v !== "string" ||
          !v.trim() ||
          v.length > CHAT_DEVICE_MAX ||
          CONTROL.test(v)
        )
          return bad;
        out.device = v.trim();
        break;
      case "x":
      case "y":
      case "toX":
      case "toY": {
        const p = point(v);
        if (p === null) return bad;
        out[k] = p;
        break;
      }
      case "durationMs":
        if (
          typeof v !== "number" ||
          !Number.isInteger(v) ||
          v < CHAT_SWIPE_MS_MIN ||
          v > CHAT_SWIPE_MS_MAX
        )
          return bad;
        out.durationMs = v;
        break;
      case "button":
        if (v !== "home" && v !== "lock") return bad;
        out.button = v;
        break;
      case "pose":
        if (!(CHAT_POSES as readonly unknown[]).includes(v)) return bad;
        out.pose = v as ChatArgs["pose"];
        break;
      case "direction":
        if (v !== "left" && v !== "right") return bad;
        out.direction = v;
        break;
      case "text": {
        if (typeof v !== "string") return bad;
        const t = v.normalize("NFC");
        const n = Array.from(t).length;
        if (n < 1) return bad;
        if (n > CHAT_TEXT_MAX) return { code: "too_long" };
        if (t.includes("\0") || firstUnmappable(t) !== -1)
          return { code: "unmappable" };
        out.text = t;
        break;
      }
      case "bundleId":
        if (!isBundleId(v)) return { code: "bad_bundle" };
        out.bundleId = v;
        break;
      case "run":
        if (side !== "hub" || typeof v !== "string" || !CMD_ID.test(v))
          return bad;
        out.run = v;
        break;
      case "app":
        if (
          side !== "hub" ||
          typeof v !== "string" ||
          !v.trim() ||
          v.length > 120 ||
          CONTROL.test(v)
        )
          return bad;
        out.app = v.trim();
        break;
      case "install": {
        if (side !== "mac" || !isObj(v)) return bad;
        const keys = Object.keys(v);
        if (
          keys.length !== 4 ||
          !keys.every((x) => ["run", "n", "sha256", "path"].includes(x))
        )
          return bad;
        if (typeof v.run !== "string" || !CMD_ID.test(v.run)) return bad;
        if (
          typeof v.n !== "number" ||
          !Number.isInteger(v.n) ||
          v.n < 0 ||
          v.n > 4
        )
          return bad;
        if (typeof v.sha256 !== "string" || !SHA.test(v.sha256)) return bad;
        if (!isAppPath(v.path)) return bad;
        out.install = { run: v.run, n: v.n, sha256: v.sha256, path: v.path };
        break;
      }
      default:
        return bad;
    }
  }
  for (const k of NEEDS[op]) if (out[k] === undefined) return bad;
  if (op === "install") {
    if (side === "hub" && !out.run) return bad;
    if (side === "mac" && !out.install) return bad;
  }
  return { args: out };
}

// ---------- counting ----------

/** Events in a sliding window: at most `max` (summed n) in any `ms` */
export class WindowCount {
  private events: { at: number; n: number }[] = [];
  constructor(
    readonly max: number,
    readonly ms: number
  ) {}

  private prune(at: number): void {
    while (this.events.length && at - this.events[0].at >= this.ms)
      this.events.shift();
  }

  /** ms until n more fit; 0 when they fit now */
  waitFor(at: number, n = 1): number {
    this.prune(at);
    let total = this.events.reduce((a, e) => a + e.n, 0);
    if (total + n <= this.max) return 0;
    if (n > this.max) return this.ms;
    for (const e of this.events) {
      total -= e.n;
      if (total + n <= this.max) return e.at + this.ms - at;
    }
    return this.ms;
  }

  add(at: number, n = 1): void {
    this.prune(at);
    this.events.push({ at, n });
  }
}

/** A token bucket: `rate` a second, at most `burst` saved up */
export class Bucket {
  private tokens: number;
  private last: number | null = null;
  constructor(
    readonly rate: number,
    readonly burst: number
  ) {
    this.tokens = burst;
  }

  private fill(at: number): void {
    if (this.last !== null)
      this.tokens = Math.min(
        this.burst,
        this.tokens + ((at - this.last) * this.rate) / 1000
      );
    this.last = at;
  }

  waitFor(at: number): number {
    this.fill(at);
    return this.tokens >= 1 ? 0 : ((1 - this.tokens) * 1000) / this.rate;
  }

  take(at: number): void {
    this.fill(at);
    this.tokens -= 1;
  }
}

export type LimitKind =
  | "action"
  | "type"
  | "shot"
  | "install"
  | "start"
  | "list";

/** Lists from one chat in any minute: each asks the Mac's simctl */
export const CHAT_LISTS_PER_MIN = 30;

export type LimitCheck =
  | { ok: true }
  | {
      code: Extract<
        ChatCode,
        "rate" | "shots_rate" | "installs_rate" | "starts_rate"
      >;
      retryS: number;
      minutes?: number;
    };

const seconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));
const minutes = (ms: number) =>
  Math.max(1, Math.min(60, Math.ceil(ms / 60_000)));

/**
 * One chat's limits on one Mac: actions (a tap, a swipe, a press, a type
 * call or an open: 4 a second and 90 a minute), typed characters (600 a
 * minute), screenshots (12 a minute), installs (6 an hour) and starts (10
 * an hour). check() looks; take() counts what was checked.
 */
export class ChatLimiter {
  private perSecond = new Bucket(CHAT_ACTIONS_PER_S, CHAT_ACTIONS_PER_S);
  private perMinute = new WindowCount(CHAT_ACTIONS_PER_MIN, 60_000);
  private chars = new WindowCount(CHAT_CHARS_PER_MIN, 60_000);
  private shots = new WindowCount(CHAT_SHOTS_PER_MIN, 60_000);
  private installs = new WindowCount(CHAT_INSTALLS_PER_HOUR, 3600_000);
  private starts = new WindowCount(CHAT_STARTS_PER_HOUR, 3600_000);
  private lists = new WindowCount(CHAT_LISTS_PER_MIN, 60_000);
  /** The last call, for forgetting an idle limiter */
  lastAt = 0;

  check(kind: LimitKind, at: number, chars = 0): LimitCheck {
    switch (kind) {
      case "shot": {
        const w = this.shots.waitFor(at);
        return w ? { code: "shots_rate", retryS: seconds(w) } : { ok: true };
      }
      case "install": {
        const w = this.installs.waitFor(at);
        return w
          ? { code: "installs_rate", retryS: seconds(w), minutes: minutes(w) }
          : { ok: true };
      }
      case "start": {
        const w = this.starts.waitFor(at);
        return w
          ? { code: "starts_rate", retryS: seconds(w), minutes: minutes(w) }
          : { ok: true };
      }
      case "list": {
        const w = this.lists.waitFor(at);
        return w ? { code: "rate", retryS: seconds(w) } : { ok: true };
      }
      default: {
        const w = Math.max(
          this.perSecond.waitFor(at),
          this.perMinute.waitFor(at),
          kind === "type" ? this.chars.waitFor(at, chars) : 0
        );
        return w ? { code: "rate", retryS: seconds(w) } : { ok: true };
      }
    }
  }

  take(kind: LimitKind, at: number, chars = 0): void {
    this.lastAt = at;
    switch (kind) {
      case "shot":
        return this.shots.add(at);
      case "install":
        return this.installs.add(at);
      case "start":
        return this.starts.add(at);
      case "list":
        return this.lists.add(at);
      default:
        this.perSecond.take(at);
        this.perMinute.add(at);
        if (kind === "type") this.chars.add(at, chars);
    }
  }
}

/**
 * How long one chat has held one device with nobody watching. Each call
 * (and each tick while it holds the device) adds the time since the last
 * one, up to the hold's own length; an owner watching resets it. At the
 * most, the chat is blocked until the owner watches or an hour passes.
 */
export class UnwatchedBudget {
  usedMs = 0;
  private lastAt: number | null = null;
  blockedAt: number | null = null;

  /** Time passes: held = the chat holds the device; watched = an owner viewer sees it */
  note(at: number, held: boolean, watched: boolean, holdMs: number): void {
    if (watched) {
      this.usedMs = 0;
      this.blockedAt = null;
    } else if (held && this.lastAt !== null && at > this.lastAt) {
      this.usedMs += Math.min(at - this.lastAt, holdMs);
    }
    this.lastAt = at;
  }

  /**
   * Holds nothing worth keeping: no time used and no block, or idle and
   * unblocked for longer than a block lasts. Only these may be forgotten
   */
  forgettable(at: number): boolean {
    if (this.blockedAt !== null)
      return at - this.blockedAt >= CHAT_UNWATCHED_RESET_MS;
    if (this.usedMs === 0) return true;
    return this.lastAt !== null && at - this.lastAt >= CHAT_UNWATCHED_RESET_MS;
  }

  check(at: number): { ok: true } | { code: "unwatched"; minutes: number } {
    if (
      this.blockedAt !== null &&
      at - this.blockedAt >= CHAT_UNWATCHED_RESET_MS
    ) {
      this.usedMs = 0;
      this.blockedAt = null;
    }
    if (this.usedMs < CHAT_UNWATCHED_MAX_MS) return { ok: true };
    this.blockedAt ??= at;
    return {
      code: "unwatched",
      minutes: minutes(this.blockedAt + CHAT_UNWATCHED_RESET_MS - at),
    };
  }
}

// ---------- the chat's input ----------

export interface Surface {
  width: number;
  height: number;
  scale: number | null;
}

/** The screen in points: the helper's surface over its scale (3 when unsaid) */
export function pointsOf(s: Surface): { w: number; h: number; scale: number } {
  const scale = s.scale && s.scale > 0 && s.scale <= 4 ? s.scale : 3;
  return {
    w: Math.round((s.width / scale) * 10) / 10,
    h: Math.round((s.height / scale) * 10) / 10,
    scale,
  };
}

/** A point to the helper's 0..65535; null when it is off the screen */
export function toNorm(
  x: number,
  y: number,
  pts: { w: number; h: number }
): { x: number; y: number } | null {
  if (!(x >= 0 && x < pts.w && y >= 0 && y < pts.h)) return null;
  const n = (v: number, max: number) =>
    Math.min(65535, Math.max(0, Math.round((v / max) * 65535)));
  return { x: n(x, pts.w), y: n(y, pts.h) };
}

/** The screen in points as a person sees it: turned, its sides swap */
export function uprightPoints(
  pts: { w: number; h: number },
  turn: number
): { w: number; h: number } {
  return turn % 2 === 1 ? { w: pts.h, h: pts.w } : { w: pts.w, h: pts.h };
}

/**
 * A chat's point on the upright picture as the same point on the helper's
 * unturned surface (the maths of unturn in lib/sim/client/input.ts); null
 * when it is off the screen. Then toNorm as if nothing were turned
 */
export function unturnPoint(
  x: number,
  y: number,
  pts: { w: number; h: number },
  turn: number
): { x: number; y: number } | null {
  const up = uprightPoints(pts, turn);
  if (!(x >= 0 && x < up.w && y >= 0 && y < up.h)) return null;
  const t = turn % 4;
  const p =
    t === 1
      ? { x: y, y: up.w - x }
      : t === 2
        ? { x: up.w - x, y: up.h - y }
        : t === 3
          ? { x: up.h - y, y: x }
          : { x, y };
  // The far edge turns onto the near one: kept just inside the screen
  const inside = (v: number, max: number) =>
    Math.min(Math.max(0, v), Math.max(0, max - 0.001));
  return { x: inside(p.x, pts.w), y: inside(p.y, pts.h) };
}

export const TAP_MS = 80;
const DRAG_SPACING_MS = 17;

/** A tap: one atomic swipe that doesn't move */
export function tapSpec(p: { x: number; y: number }) {
  return { x1: p.x, y1: p.y, x2: p.x, y2: p.y, durationMs: TAP_MS, steps: 2 };
}

export function swipeSpec(
  a: { x: number; y: number },
  b: { x: number; y: number },
  durationMs = CHAT_SWIPE_MS_DEFAULT
) {
  const d = Math.min(
    CHAT_SWIPE_MS_MAX,
    Math.max(CHAT_SWIPE_MS_MIN, Math.round(durationMs))
  );
  return {
    x1: a.x,
    y1: a.y,
    x2: b.x,
    y2: b.y,
    durationMs: d,
    steps: Math.min(120, Math.max(2, Math.round(d / DRAG_SPACING_MS))),
  };
}

/**
 * A chat's tap or swipe as the owner's pages draw it (SimMarkMsg): the
 * helper's own points, and how long a swipe's finger moves
 */
export function chatMark(
  kind: "tap" | "swipe",
  spec: { x1: number; y1: number; x2: number; y2: number; durationMs: number }
): SimMarkMsg {
  const n = (v: number) => Math.min(65535, Math.max(0, Math.round(v)));
  return {
    t: "mark",
    kind,
    x: n(spec.x1),
    y: n(spec.y1),
    toX: n(kind === "tap" ? spec.x1 : spec.x2),
    toY: n(kind === "tap" ? spec.y1 : spec.y2),
    ms:
      kind === "tap"
        ? 0
        : Math.min(MARK_MS_MAX, Math.max(0, Math.round(spec.durationMs))),
  };
}

/** The picture's long side in points, for the helper's still */
export function shotLongSide(pts: { w: number; h: number }): number {
  return Math.min(4096, Math.max(160, Math.round(Math.max(pts.w, pts.h))));
}

/** A PNG or JPEG by its first bytes; null when neither */
export function imageKind(b: Uint8Array): "png" | "jpeg" | null {
  if (
    b.length > 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  )
    return "png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return "jpeg";
  return null;
}
