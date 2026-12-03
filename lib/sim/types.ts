/**
 * Types shared by the simulator helper's wire code (lib/sim/wire.ts), the
 * process wrapper (lib/sim/helper.ts) and, later, the stream and the viewer.
 * Pure types: no runtime code, so the browser can import them too.
 */

export type TouchPhase = "down" | "move" | "up";
export type ButtonName =
  | "home"
  | "lock"
  | "side"
  | "siri"
  | "pose-closed"
  | "pose-book"
  | "pose-open"
  | "turn-portrait"
  | "turn-right"
  | "turn-left";
export type KeyAction = "press" | "down" | "up";
export type EncoderChoice = "auto" | "hardware" | "lowlatency" | "software";
export type StreamName = "h264" | "jpeg";

/** CONFIG: what the helper streams. Every field is range-checked by wire.encodeConfig. */
export interface StreamConfig {
  /** 0 = native, else 160..4096 (the helper clamps to native and rounds to even) */
  maxLongSide: number;
  h264: boolean;
  /** 1..60 */
  maxFps: number;
  /** bit/s, 100000..20000000 */
  bitrate: number;
  /** frames in flight before the helper waits for an ack, 1..8 */
  window: number;
  encoder: EncoderChoice;
  /** extra passes over a still picture, 0..3 */
  refine: number;
  /** send a key frame with this change */
  forceKey: boolean;
  /** 0 none, else 1..600 */
  keyIntervalS: number;
  jpeg: boolean;
  /** 1..30 */
  jpegFps: number;
  /** 0 or 160..4096 */
  jpegLongSide: number;
  /** 10..95 */
  jpegQuality: number;
  /** 1..4 */
  jpegWindow: number;
}

export interface XcodeVersion {
  version: string;
  build: string;
}

export interface Hello {
  proto: number;
  helper: string;
  source: string;
  xcode: XcodeVersion;
  check: "known" | "shape";
  device: {
    udid: string;
    name: string;
    runtime: string | null;
    deviceType: string | null;
  } | null;
  surface: {
    width: number;
    height: number;
    format: string;
    scale: number | null;
  } | null;
  encoders: { h264: string[]; jpeg: boolean };
  input: {
    touch: boolean;
    touch2: boolean;
    swipe: boolean;
    keys: boolean;
    text: boolean;
    buttons: ButtonName[];
    rotate: boolean;
  };
  limits: { maxIn: number; maxOut: number; inputPerSecond: number };
}

export type StartFailReason =
  | "unsupported"
  | "no_device"
  | "not_booted"
  | "busy"
  | "no_screen"
  | "bad_args"
  | "proto";

export interface StartFailed {
  proto: number;
  reason: StartFailReason;
  missing: string[];
  xcode: XcodeVersion | null;
  text: string;
  /** For "busy": the pid written in the device lock by whatever holds it. */
  holderPid: number | null;
}

export interface VideoConfig {
  stream: StreamName;
  codec: string;
  width: number;
  height: number;
  surfaceWidth: number;
  surfaceHeight: number;
  encoder: string | null;
  hardware: boolean | null;
}

export interface VideoFrame {
  stream: StreamName;
  seq: number;
  key: boolean;
  refine: boolean;
  forced: boolean;
  skipped: number;
  /** µs since the helper started (monotonic) */
  captureUs: number;
  /** capture to output, µs */
  encodeUs: number;
  width: number;
  height: number;
  /** H.264: one Annex B access unit. JPEG: one JPEG file. */
  data: Uint8Array;
}

export interface StillResult {
  width: number;
  height: number;
  format: "png" | "jpeg";
  /** a PNG over the size cap came back as JPEG */
  fellBack: boolean;
  captureUs: number;
  data: Uint8Array;
}

export interface HelperStatus {
  uptimeMs: number;
  framesRead: number;
  encoded: number;
  skippedWindow: number;
  skippedFps: number;
  encoderDrops: number;
  keyFrames: number;
  refineFrames: number;
  jpegFrames: number;
  inFlight: { h264: number; jpeg: number };
  window: { h264: number; jpeg: number };
  encoder: string | null;
  hardware: boolean | null;
  msPerFrame: { copyAvg: number; encodeAvg: number; encodeMax: number };
  bytesPerSecond: number;
  bitrate: number;
  maxFps: number;
  surface: { width: number; height: number; seed: number } | null;
  stream: { width: number; height: number; codec: string } | null;
  outQueueBytes: number;
  badAcks: number;
  input: {
    events: number;
    coalescedMoves: number;
    retries: number;
    failed: number;
    queued: number;
  };
  cpuPercent: number;
}

export type WarnCode =
  | "no_picture"
  | "touch_released"
  | "hid_restarted"
  | "encoder_fallback"
  | "log_dropped";

export type HelperEvent =
  | { event: "surface"; width: number; height: number }
  | { event: "device"; state: string }
  | { event: "warn"; code: WarnCode; text: string };

export type EndReason =
  | "bye"
  | "stdin_closed"
  | "device_shutdown"
  | "surface_lost"
  | "protocol"
  | "parent_stalled"
  | "internal";

export interface Ended {
  reason: EndReason;
  text: string;
}

export type ExitKind =
  | "normal"
  | "unsupported"
  | "device_gone"
  | "busy"
  | "protocol"
  | "crash"
  | "parent_stalled";

export interface HelperExit {
  code: number | null;
  signal: string | null;
  kind: ExitKind;
  ended?: Ended;
  stderrTail: string;
}
