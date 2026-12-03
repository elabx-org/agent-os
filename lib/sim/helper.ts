/**
 * The machine service's handle on one running simulator helper
 * (scripts/sim-helper): starts it as an attached child, speaks its protocol
 * (lib/sim/wire.ts) and turns its frames into events and promises.
 *
 * The helper is a child with stdio pipes, never detached: when the service
 * goes, its stdin closes and the helper ends, so no orphan can keep driving
 * a simulator. Signals go only to this helper's own pid, and only while it
 * is still running.
 */
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { KEYMAP } from "./keymap";
import { classifyExit } from "./restart";
import { keyShowAtOnce } from "./sps";
import type {
  ButtonName,
  Ended,
  HelperEvent,
  HelperExit,
  HelperStatus,
  Hello,
  KeyAction,
  StartFailReason,
  StillResult,
  StreamConfig,
  StreamName,
  TouchPhase,
  VideoConfig,
  VideoFrame,
} from "./types";
import {
  FrameReader,
  SIM_DRAG_SPACING_MS,
  SIM_HOLD_MS_DEFAULT,
  SIM_KEY_EVENT_MS,
  SIM_INPUT_QUEUE_MS_MAX,
  SIM_MAX_OUT_BODY,
  SIM_PROTO,
  SIM_T_ENDED,
  SIM_T_ERROR,
  SIM_T_EVENT,
  SIM_T_H264,
  SIM_T_HELLO,
  SIM_T_JPEG,
  SIM_T_OK,
  SIM_T_START_FAILED,
  SIM_T_STATUS_OUT,
  SIM_T_STILL_OUT,
  SIM_T_TOUCH,
  SIM_T_VIDEO_CONFIG,
  type SwipeSpec,
  type WireFrame,
  decodeError,
  decodeJson,
  decodeStill,
  decodeVideo,
  encodeAck,
  encodeBye,
  encodeButton,
  encodeConfig,
  encodeHidKey,
  encodeInputCancel,
  encodeKeyframe,
  encodeStatus,
  encodeStill,
  encodeSwipe,
  encodeText,
  encodeTouch,
  parseEnded,
  parseEvent,
  parseHello,
  parseStartFailed,
  parseStatus,
  parseVideoConfig,
} from "./wire";

export type StartErrorReason = StartFailReason | "timeout" | "exited" | "spawn";

export class SimHelperStartError extends Error {
  readonly reason: StartErrorReason;
  readonly missing: string[];
  readonly text: string;
  readonly exitCode: number | null;
  readonly stderrTail: string;
  /** For "busy": the pid the device lock names, if any. */
  readonly holderPid: number | null;

  constructor(o: {
    reason: StartErrorReason;
    text: string;
    missing?: string[];
    exitCode?: number | null;
    stderrTail?: string;
    holderPid?: number | null;
  }) {
    super(o.text);
    this.name = "SimHelperStartError";
    this.reason = o.reason;
    this.text = o.text;
    this.missing = o.missing ?? [];
    this.exitCode = o.exitCode ?? null;
    this.stderrTail = o.stderrTail ?? "";
    this.holderPid = o.holderPid ?? null;
  }
}

/** An ERROR reply from the helper. code is its name, such as "busy". */
export class SimHelperError extends Error {
  readonly code: string;
  readonly aboutType: number;

  constructor(code: string, text: string, aboutType: number) {
    super(text);
    this.name = "SimHelperError";
    this.code = code;
    this.aboutType = aboutType;
  }
}

export interface SimHelperOptions {
  bin: string;
  udid: string;
  developerDir: string;
  /** The screen to stream (devicectl's displayId); the helper's own pick without it */
  screen?: number;
  startTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** Ack every frame as soon as it is read (stills-only and test use). */
  autoAck?: boolean;
  /** How long an input request may wait before its own time starts
   * (default 2 s plus SIM_INPUT_QUEUE_MS_MAX). Tests shorten it. */
  inputWaitMs?: number;
  spawn?: typeof nodeSpawn;
}

const UDID_RE =
  /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
const STDERR_CAP = 64 * 1024;
const QUEUE_CAP = 256;
const STOPPED = "The simulator helper stopped";

/** An input request may wait behind up to SIM_INPUT_QUEUE_MS_MAX of other
 * queued input, then takes its own time, plus 2 s. */
export function inputTimeout(
  ownMs: number,
  waitMs = 2000 + SIM_INPUT_QUEUE_MS_MAX
): number {
  return waitMs + Math.ceil(ownMs);
}

export function validDeveloperDir(d: string): boolean {
  return (
    d.length <= 512 &&
    d.startsWith("/") &&
    d.endsWith("/Contents/Developer") &&
    !d.includes("/../") &&
    !d.includes("/./") &&
    !d.includes("//") &&
    !/[\u0000-\u001f]/.test(d)
  );
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
  kind: "ok" | "still" | "status";
}

export class SimHelper extends EventEmitter {
  readonly pid: number;
  private _hello: Hello | null = null;
  private readonly child: ChildProcess;
  private readonly reader = new FrameReader(SIM_MAX_OUT_BODY);
  private readonly opts: SimHelperOptions;
  private readonly pending = new Map<number, Pending>();
  private nextIdValue = 1;
  private stderrText = "";
  private ended: Ended | null = null;
  private exitInfo: HelperExit | null = null;
  private exitWaiters: ((e: HelperExit) => void)[] = [];
  private stopping = false;
  private blocked = false;
  private queue: { bytes: Uint8Array; move: boolean }[] = [];
  private killTimers: ReturnType<typeof setTimeout>[] = [];

  private constructor(opts: SimHelperOptions, child: ChildProcess) {
    super();
    this.opts = opts;
    this.child = child;
    this.pid = child.pid ?? -1;
  }

  get hello(): Hello {
    if (!this._hello) throw new Error("The simulator helper hasn't started");
    return this._hello;
  }

  get exited(): HelperExit | null {
    return this.exitInfo;
  }

  get stderrTail(): string {
    return this.stderrText;
  }

  static start(opts: SimHelperOptions): Promise<SimHelper> {
    if (
      !UDID_RE.test(opts.udid) ||
      !validDeveloperDir(opts.developerDir) ||
      !path.isAbsolute(opts.bin) ||
      (opts.screen !== undefined &&
        !(
          Number.isInteger(opts.screen) &&
          opts.screen >= 0 &&
          opts.screen <= 0x7fffffff
        ))
    ) {
      return Promise.reject(
        new SimHelperStartError({
          reason: "bad_args",
          text: "The simulator helper can't be started with these arguments.",
        })
      );
    }
    const spawn = opts.spawn ?? nodeSpawn;
    let child: ChildProcess;
    try {
      child = spawn(
        opts.bin,
        [
          "--proto",
          String(SIM_PROTO),
          "--udid",
          opts.udid,
          "--developer-dir",
          opts.developerDir,
          ...(opts.screen !== undefined
            ? ["--screen", String(opts.screen)]
            : []),
        ],
        {
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            HOME: process.env.HOME ?? "/",
          } as unknown as NodeJS.ProcessEnv,
          cwd: path.dirname(opts.bin),
          shell: false,
        }
      );
    } catch (e) {
      return Promise.reject(
        new SimHelperStartError({ reason: "spawn", text: (e as Error).message })
      );
    }
    const h = new SimHelper(opts, child);
    return h.begin();
  }

  private begin(): Promise<SimHelper> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err: SimHelperStartError, kill: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (kill) this.terminate(0);
        reject(err);
      };
      const timer = setTimeout(
        () =>
          fail(
            new SimHelperStartError({
              reason: "timeout",
              text: "The simulator helper didn't start in time.",
            }),
            true
          ),
        this.opts.startTimeoutMs ?? 8000
      );
      this.child.on("error", (e) => {
        fail(
          new SimHelperStartError({ reason: "spawn", text: e.message }),
          false
        );
      });
      this.child.stderr?.on("data", (d: Buffer) => {
        this.stderrText = (this.stderrText + d.toString("utf8")).slice(
          -STDERR_CAP
        );
      });
      this.child.stdin?.on("error", () => {
        // EPIPE after the helper ended: the exit handler reports it
      });
      this.child.on(
        "close",
        (code: number | null, signal: NodeJS.Signals | null) => {
          this.onExit(code, signal);
          fail(
            new SimHelperStartError({
              reason: "exited",
              text: "The simulator helper stopped before it was ready.",
              exitCode: code,
              stderrTail: this.stderrText.slice(-2000),
            }),
            false
          );
        }
      );
      this.child.stdout?.on("data", (chunk: Buffer) => {
        const frames = this.reader.push(
          new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length)
        );
        for (const f of frames) {
          if (!settled) {
            if (f.type === SIM_T_HELLO) {
              const h = parseHello(decodeJson(f));
              if (
                h &&
                h.proto === SIM_PROTO &&
                h.device?.udid !== this.opts.udid
              ) {
                // A helper (or a stale binary) answering for another device.
                this.write(encodeBye(0), false);
                fail(
                  new SimHelperStartError({
                    reason: "proto",
                    text: "The simulator helper answered for a different simulator.",
                  }),
                  true
                );
                return;
              }
              if (!h || h.proto !== SIM_PROTO) {
                this.write(encodeBye(0), false);
                fail(
                  new SimHelperStartError({
                    reason: "proto",
                    text: "The simulator helper speaks another protocol version.",
                  }),
                  true
                );
                return;
              }
              this._hello = h;
              settled = true;
              clearTimeout(timer);
              resolve(this);
              continue;
            }
            if (f.type === SIM_T_START_FAILED) {
              const s = parseStartFailed(decodeJson(f));
              fail(
                new SimHelperStartError({
                  reason: s?.reason ?? "proto",
                  text: s?.text ?? "The simulator helper couldn't start.",
                  missing: s?.missing,
                  holderPid: s?.holderPid,
                }),
                false
              );
              return;
            }
            fail(
              new SimHelperStartError({
                reason: "proto",
                text: "The simulator helper said something unexpected first.",
              }),
              true
            );
            return;
          }
          this.onFrame(f);
        }
        if (this.reader.error) {
          if (!settled)
            fail(
              new SimHelperStartError({
                reason: "proto",
                text: "The simulator helper's output is unreadable.",
              }),
              true
            );
          else this.terminate(0);
        }
      });
    });
  }

  // ---------- frames from the helper ----------

  private onFrame(f: WireFrame): void {
    switch (f.type) {
      case SIM_T_OK:
        this.settle(f.id, "ok", f.body.length ? decodeJson(f) : null);
        return;
      case SIM_T_ERROR: {
        const e = decodeError(f);
        const err = new SimHelperError(
          e?.name ?? "unknown",
          e?.text ?? "unreadable error",
          e?.aboutType ?? 0
        );
        if (f.id === 0) {
          this.emit("inputError", err);
          return;
        }
        const p = this.pending.get(f.id);
        if (p) {
          this.pending.delete(f.id);
          clearTimeout(p.timer);
          p.reject(err);
        } else if (e?.aboutType === SIM_T_TOUCH) {
          this.emit("inputError", err);
        }
        return;
      }
      case SIM_T_STILL_OUT:
        this.settle(f.id, "still", decodeStill(f));
        return;
      case SIM_T_STATUS_OUT:
        this.settle(f.id, "status", parseStatus(decodeJson(f)));
        return;
      case SIM_T_VIDEO_CONFIG: {
        const v: VideoConfig | null = parseVideoConfig(decodeJson(f));
        if (v) this.emit("videoConfig", v);
        return;
      }
      case SIM_T_H264:
      case SIM_T_JPEG: {
        const v: VideoFrame | null = decodeVideo(f);
        if (!v) return;
        // The stream header says "show each picture at once" (see sps.ts)
        if (v.stream === "h264" && v.key) v.data = keyShowAtOnce(v.data);
        if (this.opts.autoAck) this.ack(v.stream, v.seq);
        this.emit(v.stream === "h264" ? "video" : "jpeg", v);
        return;
      }
      case SIM_T_EVENT: {
        const e: HelperEvent | null = parseEvent(decodeJson(f));
        if (e) this.emit("event", e);
        return;
      }
      case SIM_T_ENDED:
        this.ended = parseEnded(decodeJson(f));
        return;
      default:
        return;
    }
  }

  private settle(id: number, kind: Pending["kind"], value: unknown): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    if (p.kind !== kind && !(kind === "ok" && p.kind === "ok")) {
      p.reject(
        new SimHelperError(
          "internal",
          "The simulator helper answered with the wrong kind of message",
          0
        )
      );
      return;
    }
    if (value === null && kind !== "ok") {
      p.reject(
        new SimHelperError(
          "internal",
          "The simulator helper's answer is unreadable",
          0
        )
      );
      return;
    }
    p.resolve(value);
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitInfo) return;
    for (const t of this.killTimers) clearTimeout(t);
    const kind =
      this.stopping && (code === 0 || signal)
        ? "normal"
        : classifyExit(code, signal, this.ended);
    this.exitInfo = {
      code,
      signal,
      kind,
      ...(this.ended ? { ended: this.ended } : {}),
      stderrTail: this.stderrText.slice(-4000),
    };
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(STOPPED));
    }
    this.pending.clear();
    this.queue = [];
    for (const w of this.exitWaiters) w(this.exitInfo);
    this.exitWaiters = [];
    this.emit("exit", this.exitInfo);
  }

  // ---------- writing ----------

  private running(): boolean {
    return (
      !this.exitInfo &&
      this.child.exitCode === null &&
      this.child.signalCode === null
    );
  }

  /** Writes, honouring the pipe's backpressure: while it is full, TOUCH
   * moves are coalesced to the newest and other messages queue (up to 256). */
  private write(bytes: Uint8Array, move: boolean): void {
    if (!this.running() || !this.child.stdin || this.child.stdin.destroyed)
      throw new Error(STOPPED);
    if (this.blocked) {
      const last = this.queue[this.queue.length - 1];
      if (move && last?.move) {
        last.bytes = bytes;
        return;
      }
      if (this.queue.length >= QUEUE_CAP)
        throw new SimHelperError(
          "busy",
          "Too many messages are waiting for the simulator helper",
          0
        );
      this.queue.push({ bytes, move });
      return;
    }
    if (!this.child.stdin.write(bytes)) {
      this.blocked = true;
      this.child.stdin.once("drain", () => this.drain());
    }
  }

  private drain(): void {
    this.blocked = false;
    while (this.queue.length && this.running()) {
      const next = this.queue.shift()!;
      if (!this.child.stdin!.write(next.bytes)) {
        this.blocked = true;
        this.child.stdin!.once("drain", () => this.drain());
        return;
      }
    }
  }

  private nextId(): number {
    const id = this.nextIdValue;
    this.nextIdValue =
      this.nextIdValue >= 0xffffffff ? 1 : this.nextIdValue + 1;
    return id;
  }

  private request<T>(
    make: (id: number) => Uint8Array,
    kind: Pending["kind"],
    timeoutMs?: number,
    cancelOnTimeout = false
  ): Promise<T> {
    let id: number;
    let bytes: Uint8Array;
    try {
      id = this.nextId();
      bytes = make(id);
    } catch (e) {
      return Promise.reject(e);
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(id);
          // An input request that timed out must not happen later: the
          // helper drops everything still queued (the caller may retry).
          if (cancelOnTimeout) this.cancelInput().catch(() => {});
          reject(
            new SimHelperError(
              "timeout",
              "The simulator helper didn't answer in time",
              0
            )
          );
        },
        timeoutMs ?? this.opts.requestTimeoutMs ?? 5000
      );
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
        kind,
      });
      try {
        this.write(bytes, false);
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }

  // ---------- the API ----------

  configure(cfg: StreamConfig): Promise<void> {
    return this.request<unknown>((id) => encodeConfig(id, cfg), "ok").then(
      () => undefined
    );
  }

  keyFrame(): Promise<{ coalesced: boolean }> {
    return this.request<unknown>((id) => encodeKeyframe(id), "ok").then(
      (v) => ({
        coalesced: !!(
          v &&
          typeof v === "object" &&
          (v as { coalesced?: unknown }).coalesced === true
        ),
      })
    );
  }

  ack(stream: StreamName, seq: number): void {
    try {
      this.write(encodeAck(stream, seq), false);
    } catch {
      // the helper is gone; the exit event says so
    }
  }

  still(o: {
    format: "png" | "jpeg";
    quality?: number;
    longSide?: number;
  }): Promise<StillResult> {
    return this.request<StillResult>(
      (id) => encodeStill(id, o),
      "still",
      10_000
    );
  }

  private statusAsked: Promise<HelperStatus> | null = null;

  /** The helper answers one status at a time: callers share the one in flight. */
  status(): Promise<HelperStatus> {
    if (this.statusAsked) return this.statusAsked;
    const asked = this.request<HelperStatus>(
      (id) => encodeStatus(id),
      "status"
    ).finally(() => {
      if (this.statusAsked === asked) this.statusAsked = null;
    });
    this.statusAsked = asked;
    return asked;
  }

  /** Fire and forget: errors come back as an "inputError" event. */
  touch(phase: TouchPhase, x: number, y: number, finger = 0): void {
    try {
      this.write(encodeTouch(0, phase, x, y, finger), phase === "move");
    } catch (e) {
      this.emit("inputError", e);
    }
  }

  swipe(s: SwipeSpec): Promise<void> {
    return this.request<unknown>(
      (id) => encodeSwipe(id, s),
      "ok",
      inputTimeout(
        Math.max(s.durationMs, (s.steps + 2) * SIM_DRAG_SPACING_MS),
        this.opts.inputWaitMs
      ),
      true
    ).then(() => undefined);
  }

  button(
    name: ButtonName,
    action: KeyAction = "press",
    holdMs = 0
  ): Promise<void> {
    return this.request<unknown>(
      (id) => encodeButton(id, name, action, holdMs),
      "ok",
      inputTimeout(
        action === "press" ? holdMs || SIM_HOLD_MS_DEFAULT : 0,
        this.opts.inputWaitMs
      ),
      true
    ).then(() => undefined);
  }

  key(usage: number, action: KeyAction = "press", mods = 0): Promise<void> {
    return this.request<unknown>(
      (id) => encodeHidKey(id, usage, action, mods),
      "ok",
      inputTimeout(100, this.opts.inputWaitMs),
      true
    ).then(() => undefined);
  }

  /** Types text with the US layout. Each character is 2 to 4 key events at
   * most 240 a second, so the timeout grows with the text. */
  text(s: string): Promise<void> {
    const events = Array.from(s).reduce(
      (n, ch) => n + (KEYMAP.get(ch)?.shift ? 4 : 2),
      0
    );
    return this.request<unknown>(
      (id) => encodeText(id, s),
      "ok",
      inputTimeout(
        // twice the usual time per key event, for a slow simulator
        events * SIM_KEY_EVENT_MS * 2,
        this.opts.inputWaitMs
      ),
      true
    ).then(() => undefined);
  }

  cancelInput(): Promise<void> {
    return this.request<unknown>((id) => encodeInputCancel(id), "ok").then(
      () => undefined
    );
  }

  /** Waits for the exit (or returns it when it already happened). */
  waitExit(): Promise<HelperExit> {
    if (this.exitInfo) return Promise.resolve(this.exitInfo);
    return new Promise((r) => this.exitWaiters.push(r));
  }

  /** BYE, end stdin, then SIGTERM after the grace period and SIGKILL 2 s later. */
  stop(graceMs = 1500): Promise<HelperExit> {
    if (this.exitInfo) return Promise.resolve(this.exitInfo);
    this.stopping = true;
    try {
      this.write(encodeBye(0), false);
    } catch {
      // already closing
    }
    this.child.stdin?.end();
    this.terminate(graceMs);
    return this.waitExit();
  }

  private terminate(graceMs: number): void {
    const signal = (s: NodeJS.Signals) => {
      if (this.running() && this.pid > 0) this.child.kill(s);
    };
    this.killTimers.push(
      setTimeout(() => {
        signal("SIGTERM");
        this.killTimers.push(setTimeout(() => signal("SIGKILL"), 2000));
      }, graceMs)
    );
  }
}
