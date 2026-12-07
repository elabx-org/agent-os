/**
 * The live simulator's contract between the viewer page and the machine
 * that runs the simulator: the /ws/sim messages both ways, the close codes,
 * the HTTP routes' shapes and every plain line the owner reads.
 *
 * Pure and browser-safe: no Node imports. The machine parses what a viewer
 * sends with parseViewerMsg and parseTouch; the page parses what a machine
 * sends with parseServerMsg (a machine is less trusted than the page: its
 * strings are cut and shown as text, never as HTML). Binary pictures go to
 * the page as the helper's own frames from the type byte on (wire.ts
 * viewerBody), rebuilt here by viewerVideo and viewerVideoConfig.
 */
import { firstUnmappable } from "./keymap";
import type { VideoConfig, VideoFrame } from "./types";
import type { SimChatsHere } from "./chat-types";
import {
  SIM_MOD_COMMAND,
  SIM_MOD_CONTROL,
  SIM_MOD_OPTION,
  SIM_MOD_SHIFT,
  SIM_T_H264,
  SIM_T_JPEG,
  SIM_T_TOUCH,
  SIM_T_VIDEO_CONFIG,
  SIM_TOUCH_DOWN,
  SIM_TOUCH_MOVE,
  SIM_TOUCH_UP,
  SIM_USAGE_MAX,
  SIM_USAGE_MIN,
  SIM_VF_FORCED,
  SIM_VF_KEY,
  SIM_VF_REFINE,
  SIM_VIDEO_HEADER,
  parseViewerBinary,
} from "./wire";

export const SIM_V = 1;
export const SIM_WS_PATH = "/ws/sim";

/** A simulator's UDID as simctl prints it */
export const UDID_RE =
  /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
/** A viewer's id: random per page load, kept across reconnects */
export const VIEWER_ID_RE = /^[A-Za-z0-9_-]{16,32}$/;

/** Close codes on /ws/sim. The page doesn't reconnect after 4403, 4404, 4409 or 4410. */
export const SIM_CLOSE = {
  bad: 4400,
  forbidden: 4403,
  gone: 4404,
  stalled: 4408,
  full: 4409,
  ended: 4410,
  rate: 4429,
  internal: 4500,
} as const;
export const SIM_CLOSE_NORMAL = 1000;
export const SIM_CLOSE_GOING_AWAY = 1001;
/** Codes after which the page shows the state instead of reconnecting */
export const SIM_CLOSE_FINAL: readonly number[] = [
  SIM_CLOSE.forbidden,
  SIM_CLOSE.gone,
  SIM_CLOSE.full,
  SIM_CLOSE.ended,
];

/** Largest text message from a viewer, in bytes */
export const VIEWER_TEXT_MAX = 2048;
/** Largest text message from the machine, in bytes */
export const SERVER_TEXT_MAX = 4096;
/** A viewer's only binary message: a touch, exactly this long */
export const VIEWER_TOUCH_BYTES = 16;
/** Characters in one typed piece */
export const TEXT_PIECE_MAX = 100;
/** Viewers on one device */
export const VIEWERS_MAX = 4;
/** A viewer must say hello within this */
export const HELLO_WAIT_MS = 5000;

export type SimClient = "phone" | "duo" | "desktop" | "mac";
export type SimPref = "auto" | "sharp" | "saver";
export type SimNet = "wifi" | "cellular" | "slow" | "unknown";
export type SimCodec = "h264" | "jpeg";
/**
 * The buttons a page may press. The pose ones are a foldable's (closed,
 * half open, open) and the rotate ones turn the device itself; a Mac lists
 * them only for a simulator whose own services take them.
 */
export const SIM_BUTTONS = [
  "home",
  "lock",
  "pose-closed",
  "pose-book",
  "pose-open",
  "rotate-left",
  "rotate-right",
] as const;
export type SimButton = (typeof SIM_BUTTONS)[number];

export const SIM_CLIENTS: readonly SimClient[] = [
  "phone",
  "duo",
  "desktop",
  "mac",
];
export const SIM_PREFS: readonly SimPref[] = ["auto", "sharp", "saver"];
export const SIM_NETS: readonly SimNet[] = [
  "wifi",
  "cellular",
  "slow",
  "unknown",
];

// ---------- viewer to machine ----------

export interface ViewerHello {
  t: "hello";
  v: 1;
  viewer: string;
  codecs: SimCodec[];
  /** 0: the decoder takes the native size; else the longest side it took */
  h264Max: number;
  screen: { w: number; h: number; dpr: number };
  client: SimClient;
  pref: SimPref;
  net: SimNet;
  visible: boolean;
}

export type ViewerMsg =
  | ViewerHello
  | { t: "ack"; s: "v" | "j"; seq: number; decodeMs: number }
  | { t: "sync" }
  | { t: "pref"; pref: SimPref }
  | { t: "visible"; visible: boolean; focused: boolean }
  | { t: "key"; usage: number; action: "press" | "down" | "up"; mods: number }
  | { t: "text"; text: string }
  | { t: "button"; name: SimButton }
  | { t: "retry" }
  | { t: "ping"; at: number }
  /** Take over from a chat, or hand back to one (step 4) */
  | { t: "drive"; action: "take" | "give" };

/** Modifier bits on {t:"key"} (the helper's SIM_MOD_*) */
export const KEY_MODS = {
  shift: SIM_MOD_SHIFT,
  control: SIM_MOD_CONTROL,
  option: SIM_MOD_OPTION,
  command: SIM_MOD_COMMAND,
} as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isNum = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const oneOf = <T extends string>(v: unknown, list: readonly T[]): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);
const onlyKeys = (o: Obj, keys: readonly string[]) =>
  Object.keys(o).every((k) => keys.includes(k));

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

function parseJsonObject(text: string, max: number): Obj | null {
  if (typeof text !== "string" || byteLength(text) > max) return null;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  return isObj(v) ? v : null;
}

/**
 * A viewer's text message, every field checked, or null (the machine then
 * closes with 4400). buttons: the buttons this device has (the helper's
 * hello); a button outside it is refused.
 */
export function parseViewerMsg(
  text: string,
  ctx: { buttons?: readonly string[] } = {}
): ViewerMsg | null {
  const o = parseJsonObject(text, VIEWER_TEXT_MAX);
  if (!o) return null;
  switch (o.t) {
    case "hello": {
      if (
        !onlyKeys(o, [
          "t",
          "v",
          "viewer",
          "codecs",
          "h264Max",
          "screen",
          "client",
          "pref",
          "net",
          "visible",
        ])
      )
        return null;
      if (o.v !== SIM_V) return null;
      if (typeof o.viewer !== "string" || !VIEWER_ID_RE.test(o.viewer))
        return null;
      if (
        !Array.isArray(o.codecs) ||
        o.codecs.length < 1 ||
        o.codecs.length > 2
      )
        return null;
      const codecs: SimCodec[] = [];
      for (const c of o.codecs) {
        if (!oneOf(c, ["h264", "jpeg"] as const) || codecs.includes(c))
          return null;
        codecs.push(c);
      }
      if (!(o.h264Max === 0 || isInt(o.h264Max, 160, 4096))) return null;
      const s = o.screen;
      if (
        !isObj(s) ||
        !onlyKeys(s, ["w", "h", "dpr"]) ||
        !isInt(s.w, 1, 10000) ||
        !isInt(s.h, 1, 10000) ||
        !isNum(s.dpr, 0.5, 5)
      )
        return null;
      if (!oneOf(o.client, SIM_CLIENTS)) return null;
      if (!oneOf(o.pref, SIM_PREFS)) return null;
      if (!oneOf(o.net, SIM_NETS)) return null;
      if (typeof o.visible !== "boolean") return null;
      return {
        t: "hello",
        v: 1,
        viewer: o.viewer,
        codecs,
        h264Max: o.h264Max as number,
        screen: { w: s.w, h: s.h, dpr: s.dpr },
        client: o.client,
        pref: o.pref,
        net: o.net,
        visible: o.visible,
      };
    }
    case "ack":
      if (!onlyKeys(o, ["t", "s", "seq", "decodeMs"])) return null;
      if (o.s !== "v" && o.s !== "j") return null;
      if (!isInt(o.seq, 1, 0xffffffff)) return null;
      if (!isNum(o.decodeMs, 0, 10000)) return null;
      return { t: "ack", s: o.s, seq: o.seq, decodeMs: o.decodeMs };
    case "sync":
    case "retry":
      return onlyKeys(o, ["t"]) ? { t: o.t } : null;
    case "pref":
      if (!onlyKeys(o, ["t", "pref"]) || !oneOf(o.pref, SIM_PREFS)) return null;
      return { t: "pref", pref: o.pref };
    case "visible":
      if (!onlyKeys(o, ["t", "visible", "focused"])) return null;
      if (typeof o.visible !== "boolean" || typeof o.focused !== "boolean")
        return null;
      return { t: "visible", visible: o.visible, focused: o.focused };
    case "key":
      if (!onlyKeys(o, ["t", "usage", "action", "mods"])) return null;
      if (!isInt(o.usage, SIM_USAGE_MIN, SIM_USAGE_MAX)) return null;
      if (!oneOf(o.action, ["press", "down", "up"] as const)) return null;
      if (!isInt(o.mods, 0, 15)) return null;
      // The helper takes modifiers with a press only
      if (o.mods !== 0 && o.action !== "press") return null;
      return { t: "key", usage: o.usage, action: o.action, mods: o.mods };
    case "text": {
      if (!onlyKeys(o, ["t", "text"]) || typeof o.text !== "string")
        return null;
      const t = o.text.normalize("NFC");
      const n = Array.from(t).length;
      if (n < 1 || n > TEXT_PIECE_MAX) return null;
      if (t.includes("\u0000") || firstUnmappable(t) !== -1) return null;
      return { t: "text", text: t };
    }
    case "button":
      if (!onlyKeys(o, ["t", "name"])) return null;
      if (!oneOf(o.name, SIM_BUTTONS)) return null;
      if (ctx.buttons && !ctx.buttons.includes(o.name)) return null;
      return { t: "button", name: o.name };
    case "ping":
      if (!onlyKeys(o, ["t", "at"]) || !isNum(o.at, 0, Number.MAX_SAFE_INTEGER))
        return null;
      return { t: "ping", at: o.at };
    case "drive":
      if (!onlyKeys(o, ["t", "action"])) return null;
      if (!oneOf(o.action, ["take", "give"] as const)) return null;
      return { t: "drive", action: o.action };
    default:
      return null;
  }
}

export interface ViewerTouch {
  phase: "down" | "move" | "up";
  x: number;
  y: number;
}

const TOUCH_PHASES = {
  [SIM_TOUCH_DOWN]: "down",
  [SIM_TOUCH_MOVE]: "move",
  [SIM_TOUCH_UP]: "up",
} as const;

/** A viewer's binary message: exactly one TOUCH, finger 0; else null */
export function parseTouch(bytes: Uint8Array): ViewerTouch | null {
  if (bytes.length !== VIEWER_TOUCH_BYTES) return null;
  const f = parseViewerBinary(bytes, 8);
  if (!f || f.type !== SIM_T_TOUCH || f.flags !== 0 || f.id !== 0) return null;
  const v = new DataView(f.body.buffer, f.body.byteOffset, f.body.byteLength);
  const phase = TOUCH_PHASES[v.getUint8(0) as 1 | 2 | 3];
  if (!phase) return null;
  if (v.getUint8(1) !== 0 || v.getUint16(6, true) !== 0) return null;
  return { phase, x: v.getUint16(2, true), y: v.getUint16(4, true) };
}

/** The page's touch message: 16 bytes from the type byte on */
export function encodeViewerTouch(
  phase: ViewerTouch["phase"],
  x: number,
  y: number
): Uint8Array {
  const out = new Uint8Array(VIEWER_TOUCH_BYTES);
  const v = new DataView(out.buffer);
  v.setUint8(0, SIM_T_TOUCH);
  v.setUint8(
    8,
    phase === "down"
      ? SIM_TOUCH_DOWN
      : phase === "move"
        ? SIM_TOUCH_MOVE
        : SIM_TOUCH_UP
  );
  const clamp = (n: number) =>
    Math.min(65535, Math.max(0, Math.round(Number.isFinite(n) ? n : 0)));
  v.setUint16(10, clamp(x), true);
  v.setUint16(12, clamp(y), true);
  return out;
}

// ---------- machine to viewer ----------

export type DriverKind = "none" | "owner" | "chat";

export interface DriverView {
  kind: DriverKind;
  /** This viewer is the one driving */
  you: boolean;
  label: string;
  hint: string | null;
  /**
   * The bar's button: "take" (a chat drives: Take over), "give" (you drive
   * and a chat waits: Hand back). Absent from an older Mac and in every
   * state without a chat
   */
  act?: "take" | "give";
}

export type QualityMode = "h264" | "jpeg" | "stills";

export interface QualityView {
  /** H.264 1..5; JPEG 0..3 (J0..J3); stills 0 */
  step: number;
  label: string;
  fps: number;
  latencyMs: number;
  mode: QualityMode;
  pref: SimPref;
  /** Slow connection right now: the page says so in words */
  slow: boolean;
  /**
   * Auto stepped the picture down for a slow connection and it isn't back
   * up yet (absent from an older Mac)
   */
  lowered?: boolean;
}

export interface InputView {
  touch: boolean;
  keys: boolean;
  text: boolean;
  buttons: SimButton[];
}

export type NoticeCode =
  | "building"
  | "look_only"
  | "lost"
  | "busy"
  | "failed"
  | "input_failed"
  | "typing_full"
  | "typing_unmappable";

export interface SimNotice {
  code: NoticeCode;
  text: string;
}

export type SimMode = "starting" | "live" | "stills";

export interface SimStateMsg {
  t: "state";
  v: 1;
  device: { udid: string; name: string; runtime: string | null };
  /** The Mac's name */
  machine: string;
  mode: SimMode;
  /** A helper or the stills loop is serving this viewer */
  live: boolean;
  driver: DriverView;
  viewers: number;
  quality: QualityView | null;
  input: InputView;
  notice: SimNotice | null;
  /**
   * Quarter turns clockwise that stand the live screen's picture upright,
   * when the Mac can tell (the iPhone Duo's inner screen is drawn turned)
   */
  turn?: 0 | 1 | 2 | 3;
}

export type EndedReason = "stopped" | "shutdown" | "off" | "idle" | "error";

export type ErrorCode =
  | "not_booted"
  | "full"
  | "most"
  | "bad"
  | "rate"
  | "internal"
  | "stalled";

/**
 * Where a chat just tapped or swiped, for the owner's watching pages: a
 * brief ring there (and a short trail for a swipe). Points are 0..65535
 * across the unturned picture, the same as the helper's; a swipe's ms is
 * how long its finger moves. An older page ignores it
 */
export interface SimMarkMsg {
  t: "mark";
  kind: "tap" | "swipe";
  x: number;
  y: number;
  toX: number;
  toY: number;
  ms: number;
}

/** The longest a swipe's trail is drawn for */
export const MARK_MS_MAX = 10_000;

export type ServerMsg =
  | SimStateMsg
  | SimMarkMsg
  | { t: "pong"; at: number }
  | { t: "ended"; reason: EndedReason; text: string }
  | { t: "error"; code: ErrorCode; text: string };

const cutTo = (v: unknown, n: number): string | null =>
  typeof v === "string" ? v.slice(0, n) : null;
const ENDED: readonly EndedReason[] = [
  "stopped",
  "shutdown",
  "off",
  "idle",
  "error",
];
const ERRORS: readonly ErrorCode[] = [
  "not_booted",
  "full",
  "most",
  "bad",
  "rate",
  "internal",
  "stalled",
];
const NOTICES: readonly NoticeCode[] = [
  "building",
  "look_only",
  "lost",
  "busy",
  "failed",
  "input_failed",
  "typing_full",
  "typing_unmappable",
];

function parseDriver(v: unknown): DriverView | null {
  if (!isObj(v) || !oneOf(v.kind, ["none", "owner", "chat"] as const))
    return null;
  if (typeof v.you !== "boolean") return null;
  const label = cutTo(v.label, 120);
  if (label === null) return null;
  const hint = v.hint === null ? null : cutTo(v.hint, 120);
  if (hint === null && v.hint !== null) return null;
  const act = oneOf(v.act, ["take", "give"] as const) ? v.act : undefined;
  return { kind: v.kind, you: v.you, label, hint, ...(act ? { act } : {}) };
}

function parseQuality(v: unknown): QualityView | null | undefined {
  if (v === null) return null;
  if (!isObj(v)) return undefined;
  if (!isInt(v.step, 0, 5) || !isInt(v.fps, 0, 240)) return undefined;
  if (!isInt(v.latencyMs, 0, 600000)) return undefined;
  if (!oneOf(v.mode, ["h264", "jpeg", "stills"] as const)) return undefined;
  if (!oneOf(v.pref, SIM_PREFS) || typeof v.slow !== "boolean")
    return undefined;
  const label = cutTo(v.label, 120);
  if (label === null) return undefined;
  if (v.lowered !== undefined && typeof v.lowered !== "boolean")
    return undefined;
  return {
    ...(typeof v.lowered === "boolean" ? { lowered: v.lowered } : {}),
    step: v.step,
    label,
    fps: v.fps,
    latencyMs: v.latencyMs,
    mode: v.mode,
    pref: v.pref,
    slow: v.slow,
  };
}

function parseInput(v: unknown): InputView | null {
  if (!isObj(v) || !Array.isArray(v.buttons)) return null;
  for (const k of ["touch", "keys", "text"]) {
    if (typeof v[k] !== "boolean") return null;
  }
  const buttons: SimButton[] = [];
  for (const b of v.buttons.slice(0, 16)) {
    if (oneOf(b, SIM_BUTTONS) && !buttons.includes(b)) buttons.push(b);
  }
  return {
    touch: v.touch as boolean,
    keys: v.keys as boolean,
    text: v.text as boolean,
    buttons,
  };
}

/** A machine's text message, checked and cut, or null (the page ignores it) */
export function parseServerMsg(text: string): ServerMsg | null {
  const o = parseJsonObject(text, SERVER_TEXT_MAX);
  if (!o) return null;
  switch (o.t) {
    case "state": {
      if (o.v !== SIM_V) return null;
      const d = o.device;
      if (!isObj(d) || typeof d.udid !== "string" || !UDID_RE.test(d.udid))
        return null;
      const name = cutTo(d.name, 120);
      const runtime = d.runtime === null ? null : cutTo(d.runtime, 120);
      if (name === null || (runtime === null && d.runtime !== null))
        return null;
      const machine = cutTo(o.machine, 120);
      if (machine === null) return null;
      if (!oneOf(o.mode, ["starting", "live", "stills"] as const)) return null;
      if (typeof o.live !== "boolean") return null;
      const driver = parseDriver(o.driver);
      if (!driver || !isInt(o.viewers, 0, 64)) return null;
      const quality = parseQuality(o.quality);
      if (quality === undefined) return null;
      const input = parseInput(o.input);
      if (!input) return null;
      let notice: SimNotice | null = null;
      if (o.notice !== null) {
        const n = o.notice;
        if (!isObj(n) || !oneOf(n.code, NOTICES)) return null;
        const t = cutTo(n.text, 300);
        if (t === null) return null;
        notice = { code: n.code, text: t };
      }
      return {
        t: "state",
        v: 1,
        device: { udid: d.udid, name, runtime },
        machine,
        mode: o.mode,
        live: o.live,
        driver,
        viewers: o.viewers,
        quality,
        input,
        notice,
        // Anything but 0..3 is as if it weren't there
        ...(isInt(o.turn, 0, 3) ? { turn: o.turn as 0 | 1 | 2 | 3 } : {}),
      };
    }
    case "mark": {
      if (!oneOf(o.kind, ["tap", "swipe"] as const)) return null;
      for (const k of ["x", "y", "toX", "toY"])
        if (!isInt(o[k], 0, 65535)) return null;
      if (!isInt(o.ms, 0, MARK_MS_MAX)) return null;
      return {
        t: "mark",
        kind: o.kind,
        x: o.x as number,
        y: o.y as number,
        toX: o.toX as number,
        toY: o.toY as number,
        ms: o.ms,
      };
    }
    case "pong":
      return isNum(o.at, 0, Number.MAX_SAFE_INTEGER)
        ? { t: "pong", at: o.at }
        : null;
    case "ended": {
      if (!oneOf(o.reason, ENDED)) return null;
      const t = cutTo(o.text, 300);
      return t === null ? null : { t: "ended", reason: o.reason, text: t };
    }
    case "error": {
      if (!oneOf(o.code, ERRORS)) return null;
      const t = cutTo(o.text, 300);
      return t === null ? null : { t: "error", code: o.code, text: t };
    }
    default:
      return null;
  }
}

// ---------- pictures ----------

/**
 * A picture as the page receives it: the helper's frame from the type byte
 * on (8-byte header, then the 24-byte video header and the data), the same
 * bytes wire.viewerBody makes of the helper's own frame.
 */
export function viewerVideo(v: VideoFrame): Uint8Array {
  const out = new Uint8Array(8 + SIM_VIDEO_HEADER + v.data.length);
  const view = new DataView(out.buffer);
  view.setUint8(0, v.stream === "h264" ? SIM_T_H264 : SIM_T_JPEG);
  const b = 8;
  view.setUint32(b + 0, v.seq >>> 0, true);
  view.setUint8(
    b + 4,
    (v.key ? SIM_VF_KEY : 0) |
      (v.refine ? SIM_VF_REFINE : 0) |
      (v.forced ? SIM_VF_FORCED : 0)
  );
  view.setUint16(b + 6, Math.min(0xffff, v.skipped), true);
  const cap = Math.max(0, Math.floor(v.captureUs));
  view.setUint32(b + 8, cap % 4294967296, true);
  view.setUint32(b + 12, Math.floor(cap / 4294967296), true);
  view.setUint32(b + 16, Math.min(0xffffffff, v.encodeUs >>> 0), true);
  view.setUint16(b + 20, v.width, true);
  view.setUint16(b + 22, v.height, true);
  out.set(v.data, b + SIM_VIDEO_HEADER);
  return out;
}

/** VIDEO_CONFIG as the page receives it: the header, then the JSON body */
export function viewerVideoConfig(c: VideoConfig): Uint8Array {
  const json = new TextEncoder().encode(
    JSON.stringify({
      stream: c.stream,
      codec: c.codec,
      width: c.width,
      height: c.height,
      surfaceWidth: c.surfaceWidth,
      surfaceHeight: c.surfaceHeight,
      encoder: c.encoder,
      hardware: c.hardware,
    })
  );
  const out = new Uint8Array(8 + json.length);
  out[0] = SIM_T_VIDEO_CONFIG;
  out.set(json, 8);
  return out;
}

// ---------- words ----------

/** "Sharp · 42 fps · 38 ms" */
export function qualityText(
  q: Pick<QualityView, "label" | "fps" | "latencyMs">
): string {
  return `${q.label} · ${q.fps} fps · ${q.latencyMs} ms`;
}

/** "on your phone", "in another window", ... */
export function clientPlace(client: SimClient): string {
  switch (client) {
    case "phone":
      return "on your phone";
    case "duo":
      return "on your iPhone Duo";
    case "desktop":
      return "in another window";
    case "mac":
      return "in the Mac app";
  }
}

/** Every line the owner reads that the machine writes */
export const SIM_TEXT = {
  notBooted: (device: string, mac: string) =>
    `${device} isn't running on ${mac}. Start it first.`,
  tooManyViewers: "Close the simulator on another device first.",
  mostLive: (mac: string, most: number) =>
    `${mac} is already showing ${most} simulator${most === 1 ? "" : "s"}. Close one first.`,
  mostRunning: (mac: string, most: number) =>
    `${mac} is already running ${most} simulator${most === 1 ? "" : "s"}. Stop one first, or allow more in Settings, Machines, ${mac}.`,
  building: (mac: string) =>
    `Setting up the live picture on ${mac}. The first time takes about a minute.`,
  busy: (mac: string, pid: number | null) =>
    pid
      ? `Something else on ${mac} is using this simulator (process ${pid}). Close it there, then try again.`
      : `Something else on ${mac} is using this simulator. Close it there, then try again.`,
  lookOnly: (xcode: string) =>
    `Live picture isn't available with ${xcode ? `Xcode ${xcode}` : "this Xcode"} yet. Showing a still every 2 seconds.`,
  lookOnlyBar: "Look only. Touch isn't available with this Xcode.",
  failed: (mac: string) =>
    `AgentOS couldn't set up the live picture on ${mac}. Showing a still every 2 seconds. The details are in Settings, Machines, ${mac}.`,
  lost: "The live picture stopped. Showing a still every 2 seconds.",
  inputFailed: "That touch didn't reach the simulator. Try again.",
  typingFull: "Typing is catching up. Wait a moment.",
  typingUnmappable:
    "Only letters, numbers and symbols on a US keyboard can be typed into the simulator.",
  stoppedBy: (device: string, client: SimClient) =>
    `${device} was stopped ${clientPlace(client)}.`,
  shutDown: (device: string, mac: string) =>
    `${device} was shut down on ${mac}.`,
  off: (hub: string) => `The simulator was turned off on ${hub}.`,
  offHere: "The simulator was turned off in Labs.",
  idle: "The simulator closed after a while with nothing on screen.",
  stalled: "The picture stopped arriving. Reconnecting.",
  notOurs: (mac: string) =>
    `AgentOS only stops simulators it started. Stop this one in Xcode on ${mac}.`,
  simOff: (mac: string) =>
    `${mac} hasn't heard that the simulator is on. Check that it shows as linked in Settings, Machines.`,
  offLabs: "The iOS Simulator is off. Turn it on in Settings, Labs.",
  noDevice: "That simulator isn't on this Mac.",
  bad: "The page sent something the simulator can't take. Reload the page.",
  rate: "Too much input at once. The picture reconnects.",
  internal: "Something went wrong on the Mac. Try again.",
} as const;

// ---------- the routes ----------

/** POST /api/sim op "here": what this Mac can do */
export type SimHereState =
  | "ready"
  | "building"
  | "stills"
  | "no_xcode"
  | "license"
  | "failed"
  | "unsupported";

export interface SimSettings {
  /** 0: until the owner stops it */
  keepMinutes: 0 | 2 | 10 | 30;
  most: 1 | 2 | 3;
}

export const SIM_SETTINGS_DEFAULT: SimSettings = { keepMinutes: 10, most: 2 };
export const KEEP_CHOICES: readonly SimSettings["keepMinutes"][] = [
  2, 10, 30, 0,
];
export const MOST_CHOICES: readonly SimSettings["most"][] = [1, 2, 3];

export interface SimUsageView {
  /** "You, from the phone · 4 min · Data saver" */
  text: string;
  /** ms */
  at: number;
}

export interface SimHere {
  v: 1;
  state: SimHereState;
  text: string | null;
  xcode: { version: string; build: string } | null;
  xcodePath: string | null;
  runtimes: string[];
  deviceCount: number;
  helper: { version: string; built: boolean } | null;
  checkedAt: number | null;
  settings: SimSettings;
  running: number;
  recent: SimUsageView[];
  /**
   * "Let chats use the simulator" on this Mac (step 4); absent from an
   * older Mac
   */
  chats?: SimChatsHere;
}

export type SimDeviceState = "booted" | "booting" | "shutdown" | "other";

export interface SimDevice {
  udid: string;
  name: string;
  /** "iOS 27.1" */
  runtime: string;
  state: SimDeviceState;
  startedByAgentOS: boolean;
  /**
   * Ever started (simctl's lastUsedAt, or running). false: never used, and
   * the picker keeps it under Other devices. An older Mac leaves it out:
   * used
   */
  used?: boolean;
  live: { viewers: number } | null;
  /** The chat holding it now (chats using the simulator), when one does */
  chat?: string;
}

export interface SimDevicesView {
  v: 1;
  devices: SimDevice[];
  most: number;
  booted: number;
}

export type SimOp =
  | "here"
  | "check"
  | "devices"
  | "start"
  | "stop"
  | "usage"
  | "chats";

/** POST /api/sim/targets */
export interface SimTarget {
  /** a machine id, or "here" for this server itself */
  id: string;
  name: string;
  kind: "machine" | "here";
  presence: "online" | "offline";
  platform: string;
  state: "ready" | "older" | "offline";
  settings: SimSettings;
  /**
   * The owner let chats use this Mac's simulator, on the hub's side (the
   * Mac keeps its own half; both must say on)
   */
  chats?: boolean;
}

export interface SimTargetsView {
  v: 1;
  hubName: string;
  targets: SimTarget[];
}

/** Route errors with their words */
export type SimRouteError =
  | "not_found"
  | "user_only"
  | "sim_off"
  | "no_device"
  | "most"
  | "not_ours"
  | "busy"
  | "bad_request"
  | "chats_off";
