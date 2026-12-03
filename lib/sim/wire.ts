/**
 * The simulator helper's wire protocol, version 1 (scripts/sim-helper/wire.h).
 *
 * Pure: no Node imports, only Uint8Array and DataView, so the browser's
 * viewer parses the same bytes with the same code. Every integer is
 * little-endian. A frame is
 *   u32 len | u8 type | u8 flags | u16 reserved | u32 id | body[len - 8]
 * and len counts everything after itself.
 *
 * The encoders throw RangeError on any field the helper would refuse, so a
 * bad value never reaches the helper. The decoders and validators never
 * throw: they return null for anything that isn't exactly right.
 */
import type {
  ButtonName,
  Ended,
  EncoderChoice,
  HelperEvent,
  HelperStatus,
  Hello,
  KeyAction,
  StartFailed,
  StillResult,
  StreamConfig,
  StreamName,
  TouchPhase,
  VideoConfig,
  VideoFrame,
  WarnCode,
  XcodeVersion,
} from "./types";

export const SIMHELPER_VERSION = "1.0.0";
export const SIM_PROTO = 1;

export const SIM_LEN_MIN = 8;
export const SIM_HEADER = 12;
export const SIM_MAX_IN_BODY = 4096;
export const SIM_MAX_OUT_BODY = 12582912;
export const SIM_VIDEO_HEADER = 24;
export const SIM_STILL_HEADER = 16;

export const SIM_T_CONFIG = 0x01;
export const SIM_T_KEYFRAME = 0x02;
export const SIM_T_ACK = 0x03;
export const SIM_T_STILL = 0x04;
export const SIM_T_STATUS = 0x05;
export const SIM_T_BYE = 0x06;
export const SIM_T_TOUCH = 0x10;
export const SIM_T_SWIPE = 0x11;
export const SIM_T_BUTTON = 0x12;
export const SIM_T_HIDKEY = 0x13;
export const SIM_T_TEXT = 0x14;
export const SIM_T_INPUT_CANCEL = 0x15;

export const SIM_T_HELLO = 0x80;
export const SIM_T_START_FAILED = 0x81;
export const SIM_T_OK = 0x82;
export const SIM_T_ERROR = 0x83;
export const SIM_T_VIDEO_CONFIG = 0x84;
export const SIM_T_H264 = 0x85;
export const SIM_T_JPEG = 0x86;
export const SIM_T_STILL_OUT = 0x87;
export const SIM_T_STATUS_OUT = 0x88;
export const SIM_T_EVENT = 0x89;
export const SIM_T_ENDED = 0x8a;

export const SIM_BODY_CONFIG = 24;
export const SIM_BODY_ACK = 8;
export const SIM_BODY_STILL = 4;
export const SIM_BODY_TOUCH = 8;
export const SIM_BODY_SWIPE = 12;
export const SIM_BODY_BUTTON = 4;
export const SIM_BODY_HIDKEY = 4;
export const SIM_TEXT_MAX_BYTES = 4000;
export const SIM_TEXT_MAX_CHARS = 1000;
export const SIM_ERROR_TEXT_MAX = 240;

export const SIM_E_BAD_LENGTH = 1;
export const SIM_E_BAD_FRAME = 2;
export const SIM_E_UNKNOWN_TYPE = 3;
export const SIM_E_BAD_VALUE = 4;
export const SIM_E_RATE_LIMITED = 5;
export const SIM_E_BUSY = 6;
export const SIM_E_NOT_SUPPORTED = 7;
export const SIM_E_DEVICE_NOT_READY = 8;
export const SIM_E_INPUT_FAILED = 9;
export const SIM_E_TEXT_UNMAPPABLE = 10;
export const SIM_E_TOO_LARGE = 11;
export const SIM_E_INTERNAL = 12;

export const SIM_LONG_SIDE_MIN = 160;
export const SIM_LONG_SIDE_MAX = 4096;
export const SIM_FPS_MAX = 60;
export const SIM_BITRATE_MIN = 100000;
export const SIM_BITRATE_MAX = 20000000;
export const SIM_WINDOW_MAX = 8;
export const SIM_ENCODER_MAX = 3;
export const SIM_REFINE_MAX = 3;
export const SIM_KEY_INTERVAL_MAX = 600;
export const SIM_JPEG_FPS_MAX = 30;
export const SIM_JPEG_QUALITY_MIN = 10;
export const SIM_JPEG_QUALITY_MAX = 95;
export const SIM_JPEG_WINDOW_MAX = 4;

export const SIM_ENC_AUTO = 0;
export const SIM_ENC_HARDWARE = 1;
export const SIM_ENC_LOWLATENCY = 2;
export const SIM_ENC_SOFTWARE = 3;

export const SIM_STREAM_H264 = 1;
export const SIM_STREAM_JPEG = 2;

export const SIM_VF_KEY = 1;
export const SIM_VF_REFINE = 2;
export const SIM_VF_FORCED = 4;

export const SIM_STILL_PNG = 1;
export const SIM_STILL_JPEG = 2;
export const SIM_STILL_QUALITY_MAX = 100;
export const SIM_STILL_FELL_BACK = 1;

export const SIM_TOUCH_DOWN = 1;
export const SIM_TOUCH_MOVE = 2;
export const SIM_TOUCH_UP = 3;

export const SIM_SWIPE_MS_MIN = 50;
export const SIM_SWIPE_MS_MAX = 5000;
export const SIM_SWIPE_STEPS_MIN = 2;
export const SIM_SWIPE_STEPS_MAX = 120;

export const SIM_BUTTON_HOME = 1;
export const SIM_BUTTON_LOCK = 2;
export const SIM_BUTTON_SIDE = 3;
export const SIM_BUTTON_SIRI = 4;
export const SIM_BUTTON_POSE_CLOSED = 5;
export const SIM_BUTTON_POSE_BOOK = 6;
export const SIM_BUTTON_POSE_OPEN = 7;
export const SIM_BUTTON_TURN_PORTRAIT = 8;
export const SIM_BUTTON_TURN_RIGHT = 9;
export const SIM_BUTTON_TURN_LEFT = 10;
export const SIM_BUTTON_MAX = 10;
export const SIM_ACTION_PRESS = 1;
export const SIM_ACTION_DOWN = 2;
export const SIM_ACTION_UP = 3;
export const SIM_HOLD_MS_MIN = 20;
export const SIM_HOLD_MS_MAX = 5000;
export const SIM_HOLD_MS_DEFAULT = 80;

export const SIM_USAGE_MIN = 4;
export const SIM_USAGE_MAX = 231;
export const SIM_MOD_SHIFT = 1;
export const SIM_MOD_CONTROL = 2;
export const SIM_MOD_OPTION = 4;
export const SIM_MOD_COMMAND = 8;

export const SIM_INPUT_PER_SECOND = 240;
export const SIM_INPUT_BURST = 60;
export const SIM_HID_QUEUE_MAX = 256;
export const SIM_INPUT_QUEUE_MS_MAX = 20000;
export const SIM_CONFIG_MIN_MS = 100;
export const SIM_KEY_EVENT_MS = 21;
export const SIM_STILL_PER_SECOND = 4;
export const SIM_KEYFRAME_MIN_MS = 500;
export const SIM_DRAG_SPACING_MS = 17;
export const SIM_STUCK_TOUCH_MS = 30000;
export const SIM_OUT_GUARD_BYTES = 4194304;
export const SIM_OUT_STALL_BYTES = 16777216;
export const SIM_OUT_STALL_MS = 30000;

export const SIM_EXIT_OK = 0;
export const SIM_EXIT_PROTOCOL = 2;
export const SIM_EXIT_UNSUPPORTED = 3;
export const SIM_EXIT_DEVICE = 4;
export const SIM_EXIT_BUSY = 5;
export const SIM_EXIT_INTERNAL = 6;
export const SIM_EXIT_BAD_ARGS = 64;

export const ERROR_NAMES: Record<number, string> = {
  [SIM_E_BAD_LENGTH]: "bad_length",
  [SIM_E_BAD_FRAME]: "bad_frame",
  [SIM_E_UNKNOWN_TYPE]: "unknown_type",
  [SIM_E_BAD_VALUE]: "bad_value",
  [SIM_E_RATE_LIMITED]: "rate_limited",
  [SIM_E_BUSY]: "busy",
  [SIM_E_NOT_SUPPORTED]: "not_supported",
  [SIM_E_DEVICE_NOT_READY]: "device_not_ready",
  [SIM_E_INPUT_FAILED]: "input_failed",
  [SIM_E_TEXT_UNMAPPABLE]: "text_unmappable",
  [SIM_E_TOO_LARGE]: "too_large",
  [SIM_E_INTERNAL]: "internal",
};

export interface WireFrame {
  type: number;
  flags: number;
  id: number;
  body: Uint8Array;
}

export interface WireError {
  /** bad_length: a length that can't be framed. bad_header: flags or the
   * reserved bytes aren't 0, which the protocol never sends. */
  code: "bad_length" | "bad_header";
  len: number;
}

// ---------- reading ----------

/**
 * Splits a byte stream into frames. Partial frames are kept across pushes.
 * A length below 8 or above 8 + maxBody can't be resynchronised: the reader
 * records the error and every later push returns nothing. So does a frame
 * whose flags or reserved bytes aren't 0: neither side ever sends one.
 */
export class FrameReader {
  private buf = new Uint8Array(0);
  private used = 0;
  private err: WireError | null = null;
  private readonly maxBody: number;

  // No parameter property: the Mac's dev scripts load this file with Node's
  // type stripping, which only erases types.
  constructor(maxBody: number) {
    this.maxBody = maxBody;
  }

  get error(): WireError | null {
    return this.err;
  }

  get buffered(): number {
    return this.used;
  }

  push(chunk: Uint8Array): WireFrame[] {
    if (this.err) return [];
    this.append(chunk);
    const out: WireFrame[] = [];
    let off = 0;
    const view = new DataView(this.buf.buffer, this.buf.byteOffset, this.used);
    while (this.used - off >= 4) {
      const len = view.getUint32(off, true);
      if (len < SIM_LEN_MIN || len > SIM_LEN_MIN + this.maxBody) {
        this.err = { code: "bad_length", len };
        this.buf = new Uint8Array(0);
        this.used = 0;
        return out;
      }
      if (this.used - off < 4 + len) break;
      if (view.getUint8(off + 5) !== 0 || view.getUint16(off + 6, true) !== 0) {
        this.err = { code: "bad_header", len };
        this.buf = new Uint8Array(0);
        this.used = 0;
        return out;
      }
      out.push({
        type: view.getUint8(off + 4),
        flags: view.getUint8(off + 5),
        id: view.getUint32(off + 8, true),
        body: this.buf.slice(off + SIM_HEADER, off + 4 + len),
      });
      off += 4 + len;
    }
    if (off > 0) {
      this.buf.copyWithin(0, off, this.used);
      this.used -= off;
    }
    return out;
  }

  private append(chunk: Uint8Array): void {
    const need = this.used + chunk.length;
    if (need > this.buf.length) {
      const next = new Uint8Array(Math.max(need, this.buf.length * 2, 4096));
      next.set(this.buf.subarray(0, this.used));
      this.buf = next;
    }
    this.buf.set(chunk, this.used);
    this.used = need;
  }
}

// ---------- writing ----------

function u32(name: string, v: number): number {
  if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) {
    throw new RangeError(`${name} must be a whole number from 0 to 4294967295`);
  }
  return v;
}

function intIn(name: string, v: number, min: number, max: number): number {
  if (!Number.isInteger(v) || v < min || v > max) {
    throw new RangeError(
      `${name} must be a whole number from ${min} to ${max}`
    );
  }
  return v;
}

function sideIn(name: string, v: number): number {
  if (v === 0) return 0;
  return intIn(name, v, SIM_LONG_SIDE_MIN, SIM_LONG_SIDE_MAX);
}

function needId(id: number): number {
  if (u32("id", id) === 0) throw new RangeError("this message needs an id");
  return id;
}

function frame(
  type: number,
  id: number,
  bodyLen: number
): {
  bytes: Uint8Array;
  view: DataView;
} {
  const bytes = new Uint8Array(SIM_HEADER + bodyLen);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, SIM_LEN_MIN + bodyLen, true);
  view.setUint8(4, type);
  view.setUint32(8, u32("id", id), true);
  return { bytes, view };
}

const B = SIM_HEADER; // body offset inside an encoded frame

const ENCODERS: EncoderChoice[] = [
  "auto",
  "hardware",
  "lowlatency",
  "software",
];

export function encodeConfig(id: number, c: StreamConfig): Uint8Array {
  needId(id);
  const enc = ENCODERS.indexOf(c.encoder);
  if (enc < 0)
    throw new RangeError(
      "encoder must be auto, hardware, lowlatency or software"
    );
  const { bytes, view } = frame(SIM_T_CONFIG, id, SIM_BODY_CONFIG);
  view.setUint16(B + 0, sideIn("maxLongSide", c.maxLongSide), true);
  view.setUint8(B + 2, c.h264 ? 1 : 0);
  view.setUint8(B + 3, intIn("maxFps", c.maxFps, 1, SIM_FPS_MAX));
  view.setUint32(
    B + 4,
    intIn("bitrate", c.bitrate, SIM_BITRATE_MIN, SIM_BITRATE_MAX),
    true
  );
  view.setUint8(B + 8, intIn("window", c.window, 1, SIM_WINDOW_MAX));
  view.setUint8(B + 9, enc);
  view.setUint8(B + 10, intIn("refine", c.refine, 0, SIM_REFINE_MAX));
  view.setUint8(B + 11, c.forceKey ? 1 : 0);
  view.setUint16(
    B + 12,
    intIn("keyIntervalS", c.keyIntervalS, 0, SIM_KEY_INTERVAL_MAX),
    true
  );
  view.setUint8(B + 14, c.jpeg ? 1 : 0);
  view.setUint8(B + 15, intIn("jpegFps", c.jpegFps, 1, SIM_JPEG_FPS_MAX));
  view.setUint16(B + 16, sideIn("jpegLongSide", c.jpegLongSide), true);
  view.setUint8(
    B + 18,
    intIn(
      "jpegQuality",
      c.jpegQuality,
      SIM_JPEG_QUALITY_MIN,
      SIM_JPEG_QUALITY_MAX
    )
  );
  view.setUint8(
    B + 19,
    intIn("jpegWindow", c.jpegWindow, 1, SIM_JPEG_WINDOW_MAX)
  );
  return bytes;
}

export function encodeKeyframe(id: number): Uint8Array {
  return frame(SIM_T_KEYFRAME, needId(id), 0).bytes;
}

export function encodeAck(stream: StreamName, seq: number): Uint8Array {
  const { bytes, view } = frame(SIM_T_ACK, 0, SIM_BODY_ACK);
  if (stream !== "h264" && stream !== "jpeg")
    throw new RangeError("stream must be h264 or jpeg");
  view.setUint8(B, stream === "h264" ? SIM_STREAM_H264 : SIM_STREAM_JPEG);
  view.setUint32(B + 4, u32("seq", seq), true);
  return bytes;
}

export function encodeStill(
  id: number,
  o: { format: "png" | "jpeg"; quality?: number; longSide?: number }
): Uint8Array {
  needId(id);
  const { bytes, view } = frame(SIM_T_STILL, id, SIM_BODY_STILL);
  if (o.format === "png") {
    if ((o.quality ?? 0) !== 0)
      throw new RangeError("a PNG has no quality: use 0");
    view.setUint8(B, SIM_STILL_PNG);
  } else if (o.format === "jpeg") {
    view.setUint8(B, SIM_STILL_JPEG);
    view.setUint8(
      B + 1,
      intIn(
        "quality",
        o.quality ?? 80,
        SIM_JPEG_QUALITY_MIN,
        SIM_STILL_QUALITY_MAX
      )
    );
  } else {
    throw new RangeError("format must be png or jpeg");
  }
  view.setUint16(B + 2, sideIn("longSide", o.longSide ?? 0), true);
  return bytes;
}

export function encodeStatus(id: number): Uint8Array {
  return frame(SIM_T_STATUS, needId(id), 0).bytes;
}

export function encodeBye(id: number): Uint8Array {
  return frame(SIM_T_BYE, id, 0).bytes;
}

const PHASES: Record<TouchPhase, number> = {
  down: SIM_TOUCH_DOWN,
  move: SIM_TOUCH_MOVE,
  up: SIM_TOUCH_UP,
};

/** x and y are fractions of the surface in its native orientation, 0..65535. */
export function encodeTouch(
  id: number,
  phase: TouchPhase,
  x: number,
  y: number,
  finger = 0
): Uint8Array {
  const p = PHASES[phase];
  if (!p) throw new RangeError("phase must be down, move or up");
  const { bytes, view } = frame(SIM_T_TOUCH, id, SIM_BODY_TOUCH);
  view.setUint8(B, p);
  view.setUint8(B + 1, intIn("finger", finger, 0, 1));
  view.setUint16(B + 2, intIn("x", x, 0, 65535), true);
  view.setUint16(B + 4, intIn("y", y, 0, 65535), true);
  return bytes;
}

export interface SwipeSpec {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  durationMs: number;
  steps: number;
}

export function encodeSwipe(id: number, s: SwipeSpec): Uint8Array {
  needId(id);
  const { bytes, view } = frame(SIM_T_SWIPE, id, SIM_BODY_SWIPE);
  view.setUint16(B + 0, intIn("x1", s.x1, 0, 65535), true);
  view.setUint16(B + 2, intIn("y1", s.y1, 0, 65535), true);
  view.setUint16(B + 4, intIn("x2", s.x2, 0, 65535), true);
  view.setUint16(B + 6, intIn("y2", s.y2, 0, 65535), true);
  view.setUint16(
    B + 8,
    intIn("durationMs", s.durationMs, SIM_SWIPE_MS_MIN, SIM_SWIPE_MS_MAX),
    true
  );
  view.setUint8(
    B + 10,
    intIn("steps", s.steps, SIM_SWIPE_STEPS_MIN, SIM_SWIPE_STEPS_MAX)
  );
  return bytes;
}

export const BUTTON_CODES: Record<ButtonName, number> = {
  home: SIM_BUTTON_HOME,
  lock: SIM_BUTTON_LOCK,
  side: SIM_BUTTON_SIDE,
  siri: SIM_BUTTON_SIRI,
  "pose-closed": SIM_BUTTON_POSE_CLOSED,
  "pose-book": SIM_BUTTON_POSE_BOOK,
  "pose-open": SIM_BUTTON_POSE_OPEN,
  "turn-portrait": SIM_BUTTON_TURN_PORTRAIT,
  "turn-right": SIM_BUTTON_TURN_RIGHT,
  "turn-left": SIM_BUTTON_TURN_LEFT,
};

const ACTIONS: Record<KeyAction, number> = {
  press: SIM_ACTION_PRESS,
  down: SIM_ACTION_DOWN,
  up: SIM_ACTION_UP,
};

/** holdMs: press 0 (meaning 80) or 20..5000; down and up take 0. */
export function encodeButton(
  id: number,
  name: ButtonName,
  action: KeyAction = "press",
  holdMs = 0
): Uint8Array {
  needId(id);
  const b = BUTTON_CODES[name];
  const a = ACTIONS[action];
  if (!b) throw new RangeError("not a button the helper knows");
  if (!a) throw new RangeError("action must be press, down or up");
  if (a === SIM_ACTION_PRESS) {
    if (holdMs !== 0) intIn("holdMs", holdMs, SIM_HOLD_MS_MIN, SIM_HOLD_MS_MAX);
  } else if (holdMs !== 0) {
    throw new RangeError("holdMs is only for press");
  }
  const { bytes, view } = frame(SIM_T_BUTTON, id, SIM_BODY_BUTTON);
  view.setUint8(B, b);
  view.setUint8(B + 1, a);
  view.setUint16(B + 2, holdMs, true);
  return bytes;
}

/** usage: a keyboard-page HID usage (4..231). mods: SIM_MOD_* bits, press only. */
export function encodeHidKey(
  id: number,
  usage: number,
  action: KeyAction = "press",
  mods = 0
): Uint8Array {
  needId(id);
  const a = ACTIONS[action];
  if (!a) throw new RangeError("action must be press, down or up");
  intIn("modifiers", mods, 0, 15);
  if (mods !== 0 && a !== SIM_ACTION_PRESS)
    throw new RangeError("modifiers are only for press");
  const { bytes, view } = frame(SIM_T_HIDKEY, id, SIM_BODY_HIDKEY);
  view.setUint16(B, intIn("usage", usage, SIM_USAGE_MIN, SIM_USAGE_MAX), true);
  view.setUint8(B + 2, a);
  view.setUint8(B + 3, mods);
  return bytes;
}

export function encodeText(id: number, text: string): Uint8Array {
  needId(id);
  if (typeof text !== "string" || text.length === 0)
    throw new RangeError("text is empty");
  if (text.includes("\u0000")) throw new RangeError("text has a NUL character");
  let chars = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0xd800 && cp <= 0xdfff)
      throw new RangeError("text has a broken character");
    chars++;
  }
  if (chars > SIM_TEXT_MAX_CHARS)
    throw new RangeError(`text is over ${SIM_TEXT_MAX_CHARS} characters`);
  const utf8 = new TextEncoder().encode(text);
  if (utf8.length > SIM_TEXT_MAX_BYTES)
    throw new RangeError(`text is over ${SIM_TEXT_MAX_BYTES} bytes`);
  const { bytes } = frame(SIM_T_TEXT, id, utf8.length);
  bytes.set(utf8, B);
  return bytes;
}

export function encodeInputCancel(id: number): Uint8Array {
  return frame(SIM_T_INPUT_CANCEL, needId(id), 0).bytes;
}

// ---------- decoding ----------

function dv(b: Uint8Array): DataView {
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

function u64(view: DataView, off: number): number {
  return view.getUint32(off, true) + view.getUint32(off + 4, true) * 4294967296;
}

export function decodeVideo(f: WireFrame): VideoFrame | null {
  if (f.type !== SIM_T_H264 && f.type !== SIM_T_JPEG) return null;
  if (f.body.length <= SIM_VIDEO_HEADER) return null;
  const v = dv(f.body);
  const flags = v.getUint8(4);
  return {
    stream: f.type === SIM_T_H264 ? "h264" : "jpeg",
    seq: v.getUint32(0, true),
    key: (flags & SIM_VF_KEY) !== 0,
    refine: (flags & SIM_VF_REFINE) !== 0,
    forced: (flags & SIM_VF_FORCED) !== 0,
    skipped: v.getUint16(6, true),
    captureUs: u64(v, 8),
    encodeUs: v.getUint32(16, true),
    width: v.getUint16(20, true),
    height: v.getUint16(22, true),
    data: f.body.subarray(SIM_VIDEO_HEADER),
  };
}

export function decodeStill(f: WireFrame): StillResult | null {
  if (f.type !== SIM_T_STILL_OUT || f.body.length <= SIM_STILL_HEADER)
    return null;
  const v = dv(f.body);
  const fmt = v.getUint8(4);
  if (fmt !== SIM_STILL_PNG && fmt !== SIM_STILL_JPEG) return null;
  return {
    width: v.getUint16(0, true),
    height: v.getUint16(2, true),
    format: fmt === SIM_STILL_PNG ? "png" : "jpeg",
    fellBack: (v.getUint8(5) & SIM_STILL_FELL_BACK) !== 0,
    captureUs: u64(v, 8),
    data: f.body.subarray(SIM_STILL_HEADER),
  };
}

export interface WireErrorReply {
  code: number;
  name: string;
  aboutType: number;
  text: string;
}

const utf8Decoder = () => new TextDecoder("utf-8", { fatal: false });

export function decodeError(f: WireFrame): WireErrorReply | null {
  if (f.type !== SIM_T_ERROR || f.body.length < 4) return null;
  if (f.body.length > 4 + SIM_ERROR_TEXT_MAX) return null;
  const v = dv(f.body);
  const code = v.getUint16(0, true);
  return {
    code,
    name: ERROR_NAMES[code] ?? "unknown",
    aboutType: v.getUint8(2),
    text: utf8Decoder().decode(f.body.subarray(4)).slice(0, 200),
  };
}

export function decodeJson(f: WireFrame): unknown {
  try {
    return JSON.parse(utf8Decoder().decode(f.body));
  } catch {
    return null;
  }
}

/** A viewer WebSocket message carries a frame from its type byte on. */
export function viewerBody(f: WireFrame): Uint8Array {
  const out = new Uint8Array(8 + f.body.length);
  const v = dv(out);
  v.setUint8(0, f.type);
  v.setUint8(1, f.flags);
  v.setUint32(4, f.id, true);
  out.set(f.body, 8);
  return out;
}

export function parseViewerBinary(
  bytes: Uint8Array,
  maxBody = SIM_MAX_OUT_BODY
): WireFrame | null {
  if (bytes.length < SIM_LEN_MIN || bytes.length > SIM_LEN_MIN + maxBody)
    return null;
  const v = dv(bytes);
  if (v.getUint16(2, true) !== 0) return null;
  return {
    type: v.getUint8(0),
    flags: v.getUint8(1),
    id: v.getUint32(4, true),
    body: bytes.slice(8),
  };
}

// ---------- strict validators for the helper's JSON bodies ----------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (
  v: unknown,
  min = 0,
  max = Number.MAX_SAFE_INTEGER
): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isNum = (
  v: unknown,
  min = 0,
  max = Number.MAX_SAFE_INTEGER
): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const cut = (s: string) => s.slice(0, 200);
function str(v: unknown): string | null {
  return typeof v === "string" ? cut(v) : null;
}
function strOrNull(v: unknown): string | null | undefined {
  if (v === null) return null;
  return typeof v === "string" ? cut(v) : undefined;
}

function xcodeOf(v: unknown): XcodeVersion | null {
  if (!isObj(v)) return null;
  const version = str(v.version);
  const build = str(v.build);
  return version !== null && build !== null ? { version, build } : null;
}

const BUTTONS = Object.keys(BUTTON_CODES) as ButtonName[];
const H264_ENCODERS = ["hardware", "lowlatency", "software"];

export function parseHello(v: unknown): Hello | null {
  if (!isObj(v) || !isInt(v.proto, 0, 255)) return null;
  const helper = str(v.helper);
  const source = str(v.source);
  const xcode = xcodeOf(v.xcode);
  if (helper === null || source === null || !xcode) return null;
  if (v.check !== "known" && v.check !== "shape") return null;
  let device: Hello["device"] = null;
  if (v.device !== null) {
    const d = v.device;
    if (!isObj(d)) return null;
    const udid = str(d.udid);
    const name = str(d.name);
    const runtime = strOrNull(d.runtime);
    const deviceType = strOrNull(d.deviceType);
    if (
      udid === null ||
      name === null ||
      runtime === undefined ||
      deviceType === undefined
    )
      return null;
    device = { udid, name, runtime, deviceType };
  }
  let surface: Hello["surface"] = null;
  if (v.surface !== null && v.surface !== undefined) {
    const s = v.surface;
    if (!isObj(s) || !isInt(s.width, 1, 65535) || !isInt(s.height, 1, 65535))
      return null;
    const format = str(s.format);
    if (format === null) return null;
    if (s.scale !== null && !isNum(s.scale, 0, 16)) return null;
    surface = {
      width: s.width,
      height: s.height,
      format,
      scale: s.scale as number | null,
    };
  }
  const e = v.encoders;
  if (!isObj(e) || !Array.isArray(e.h264) || typeof e.jpeg !== "boolean")
    return null;
  const h264 = e.h264.filter(
    (x): x is string => typeof x === "string" && H264_ENCODERS.includes(x)
  );
  const i = v.input;
  if (!isObj(i) || !Array.isArray(i.buttons)) return null;
  for (const k of ["touch", "touch2", "swipe", "keys", "text", "rotate"]) {
    if (typeof i[k] !== "boolean") return null;
  }
  const buttons = i.buttons.filter((x): x is ButtonName =>
    BUTTONS.includes(x as ButtonName)
  );
  const l = v.limits;
  if (
    !isObj(l) ||
    !isInt(l.maxIn) ||
    !isInt(l.maxOut) ||
    !isInt(l.inputPerSecond)
  )
    return null;
  return {
    proto: v.proto,
    helper,
    source,
    xcode,
    check: v.check,
    device,
    surface,
    encoders: { h264, jpeg: e.jpeg },
    input: {
      touch: i.touch as boolean,
      touch2: i.touch2 as boolean,
      swipe: i.swipe as boolean,
      keys: i.keys as boolean,
      text: i.text as boolean,
      buttons,
      rotate: i.rotate as boolean,
    },
    limits: {
      maxIn: l.maxIn,
      maxOut: l.maxOut,
      inputPerSecond: l.inputPerSecond,
    },
  };
}

const FAIL_REASONS = [
  "unsupported",
  "no_device",
  "not_booted",
  "busy",
  "no_screen",
  "bad_args",
  "proto",
];

export function parseStartFailed(v: unknown): StartFailed | null {
  if (!isObj(v) || !isInt(v.proto, 0, 255)) return null;
  if (typeof v.reason !== "string" || !FAIL_REASONS.includes(v.reason))
    return null;
  if (!Array.isArray(v.missing)) return null;
  const missing = v.missing
    .filter((x): x is string => typeof x === "string")
    .slice(0, 50)
    .map(cut);
  const text = str(v.text);
  if (text === null) return null;
  const xcode = v.xcode === null ? null : xcodeOf(v.xcode);
  if (v.xcode !== null && !xcode) return null;
  const holderPid =
    v.holderPid === undefined || v.holderPid === null
      ? null
      : isInt(v.holderPid, 2, 0x7fffffff)
        ? v.holderPid
        : null;
  return {
    proto: v.proto,
    reason: v.reason as StartFailed["reason"],
    missing,
    xcode,
    text,
    holderPid,
  };
}

export function parseVideoConfig(v: unknown): VideoConfig | null {
  if (!isObj(v)) return null;
  if (v.stream !== "h264" && v.stream !== "jpeg") return null;
  const codec = str(v.codec);
  if (codec === null) return null;
  if (
    v.stream === "h264" ? !/^avc1\.[0-9a-f]{6}$/.test(codec) : codec !== "jpeg"
  )
    return null;
  for (const k of ["width", "height", "surfaceWidth", "surfaceHeight"]) {
    if (!isInt(v[k], 1, 65535)) return null;
  }
  const encoder = strOrNull(v.encoder);
  if (encoder === undefined) return null;
  if (v.hardware !== null && typeof v.hardware !== "boolean") return null;
  return {
    stream: v.stream,
    codec,
    width: v.width as number,
    height: v.height as number,
    surfaceWidth: v.surfaceWidth as number,
    surfaceHeight: v.surfaceHeight as number,
    encoder,
    hardware: v.hardware as boolean | null,
  };
}

function numbers<K extends string>(
  o: unknown,
  keys: readonly K[]
): Record<K, number> | null {
  if (!isObj(o)) return null;
  const out = {} as Record<K, number>;
  for (const k of keys) {
    if (!isNum(o[k])) return null;
    out[k] = o[k] as number;
  }
  return out;
}

const STATUS_COUNTS = [
  "uptimeMs",
  "framesRead",
  "encoded",
  "skippedWindow",
  "skippedFps",
  "encoderDrops",
  "keyFrames",
  "refineFrames",
  "jpegFrames",
  "bytesPerSecond",
  "bitrate",
  "maxFps",
  "outQueueBytes",
  "badAcks",
  "cpuPercent",
] as const;

export function parseStatus(v: unknown): HelperStatus | null {
  const top = numbers(v, STATUS_COUNTS);
  if (!top || !isObj(v)) return null;
  const inFlight = numbers(v.inFlight, ["h264", "jpeg"] as const);
  const window = numbers(v.window, ["h264", "jpeg"] as const);
  const ms = numbers(v.msPerFrame, [
    "copyAvg",
    "encodeAvg",
    "encodeMax",
  ] as const);
  const input = numbers(v.input, [
    "events",
    "coalescedMoves",
    "retries",
    "failed",
    "queued",
  ] as const);
  if (!inFlight || !window || !ms || !input) return null;
  const encoder = strOrNull(v.encoder);
  if (encoder === undefined) return null;
  if (v.hardware !== null && typeof v.hardware !== "boolean") return null;
  let surface: HelperStatus["surface"] = null;
  if (v.surface !== null) {
    const s = numbers(v.surface, ["width", "height", "seed"] as const);
    if (!s) return null;
    surface = s;
  }
  let stream: HelperStatus["stream"] = null;
  if (v.stream !== null) {
    const s = numbers(v.stream, ["width", "height"] as const);
    const codec = isObj(v.stream) ? str(v.stream.codec) : null;
    if (!s || codec === null) return null;
    stream = { ...s, codec };
  }
  return {
    ...top,
    inFlight,
    window,
    encoder,
    hardware: v.hardware as boolean | null,
    msPerFrame: ms,
    surface,
    stream,
    input,
  };
}

const WARN_CODES: WarnCode[] = [
  "no_picture",
  "touch_released",
  "hid_restarted",
  "encoder_fallback",
  "log_dropped",
];

export function parseEvent(v: unknown): HelperEvent | null {
  if (!isObj(v)) return null;
  if (v.event === "surface") {
    if (!isInt(v.width, 1, 65535) || !isInt(v.height, 1, 65535)) return null;
    return { event: "surface", width: v.width, height: v.height };
  }
  if (v.event === "device") {
    const state = str(v.state);
    return state === null ? null : { event: "device", state };
  }
  if (v.event === "warn") {
    const text = str(v.text);
    if (text === null || !WARN_CODES.includes(v.code as WarnCode)) return null;
    return { event: "warn", code: v.code as WarnCode, text };
  }
  return null;
}

const END_REASONS = [
  "bye",
  "stdin_closed",
  "device_shutdown",
  "surface_lost",
  "protocol",
  "parent_stalled",
  "internal",
];

export function parseEnded(v: unknown): Ended | null {
  if (
    !isObj(v) ||
    typeof v.reason !== "string" ||
    !END_REASONS.includes(v.reason)
  )
    return null;
  const text = str(v.text);
  if (text === null) return null;
  return { reason: v.reason as Ended["reason"], text };
}

// ---------- small helpers ----------

/** A position inside a size, as the helper's 0..65535 fraction (clamped). */
export function toFraction(value: number, size: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(size) || size <= 0) return 0;
  const f = Math.round((value / size) * 65535);
  return Math.min(65535, Math.max(0, f));
}

/** The NAL unit types in an Annex B access unit, in order. */
export function annexbNalTypes(data: Uint8Array): number[] {
  return annexbNals(data).map((n) => n[0] & 0x1f);
}

/** The NAL units of an Annex B access unit, without their start codes. */
export function annexbNals(data: Uint8Array): Uint8Array[] {
  const starts: { at: number; len: number }[] = [];
  for (let i = 0; i + 3 <= data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0) {
      if (data[i + 2] === 1) {
        starts.push({ at: i, len: 3 });
        i += 2;
      } else if (
        data[i + 2] === 0 &&
        i + 3 < data.length &&
        data[i + 3] === 1
      ) {
        starts.push({ at: i, len: 4 });
        i += 3;
      }
    }
  }
  const out: Uint8Array[] = [];
  for (let k = 0; k < starts.length; k++) {
    const from = starts[k].at + starts[k].len;
    const to = k + 1 < starts.length ? starts[k + 1].at : data.length;
    if (to > from) out.push(data.subarray(from, to));
  }
  return out;
}

/** "avc1.PPCCLL" from an SPS NAL unit (with its header byte). */
export function codecFromSps(sps: Uint8Array): string | null {
  if (sps.length < 4 || (sps[0] & 0x1f) !== 7) return null;
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  return `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`;
}
