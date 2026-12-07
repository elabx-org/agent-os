/**
 * One live simulator on this Mac and everyone watching it: the helper's
 * life (built through ensureHelper, started through SimHelper, restarted by
 * lib/sim/restart.ts), the viewers and their ack windows (lib/sim/pacing.ts,
 * the only place the window is enforced), the quality steps
 * (lib/sim/quality.ts), the driving lock (lib/sim/drive.ts), still pictures
 * when there is no helper, the keep-alive and the usage log.
 *
 * Everything that touches the Mac comes in through SessionDeps, so the
 * tests and the Linux rig drive it with the fake helper.
 */
import type { HelperBuild } from "./build";
import {
  HELD_BUTTONS,
  heldAfter,
  isPoseButton,
  mayFold,
  pickDisplay,
  type HeldButton,
  type SimDisplay,
} from "./displays";
import {
  CHAT_IDLE_MS,
  chatLook,
  driverView,
  initialDrive,
  nextDeadline,
  retryS,
  step as driveStep,
  type ChatEndWhy,
  type DriveState,
  type OwnerInput,
} from "./drive";
import {
  chatMark,
  imageKind,
  pointsOf,
  shotLongSide,
  swipeSpec,
  tapSpec,
  toNorm,
  unturnPoint,
  uprightPoints,
  type ChatLimiter,
  type UnwatchedBudget,
} from "./chat-rules";
import {
  CHAT_READY_WAIT_MS,
  CHAT_SHOT_FULL_MAX,
  CHAT_SHOT_MAX,
  CHAT_TURN_SETTLE_MS,
  type ChatCode,
  type ChatPose,
  type ChatRefusalParams,
  type ShotUnit,
} from "./chat-types";
import type { SimHelper } from "./helper";
import {
  KeyLimiter,
  ack as ackPace,
  choosePacer,
  fellBehind,
  hasRoom,
  helperAckTarget,
  newPace,
  noteCatchUp,
  offerH264,
  offerJpeg,
  oldestAge,
  resetPace,
  stalled,
  type PaceViewer,
} from "./pacing";
import {
  SIM_CLOSE,
  SIM_CLOSE_NORMAL,
  SIM_TEXT,
  SIM_V,
  clientPlace,
  type EndedReason,
  type InputView,
  type QualityView,
  type ServerMsg,
  SIM_BUTTONS,
  type SimButton,
  type SimClient,
  type SimMode,
  type SimNet,
  type SimNotice,
  type SimPref,
  type SimSettings,
  type SimMarkMsg,
  type SimStateMsg,
  type ViewerHello,
  type ViewerMsg,
  type ViewerTouch,
  viewerVideo,
  viewerVideoConfig,
} from "./protocol";
import { RttMeter, StepController, h264Step, jpegStep } from "./quality";
import { classifyExit, restartDelay } from "./restart";
import { fitShot, type FittedShot } from "./png";
import type { ListedDevice } from "./simctl";
import {
  StillLimiter,
  jpegSize,
  jpegViewerFrame,
  stillsConfig,
} from "./stills";
import type {
  HelperEvent,
  HelperExit,
  Hello,
  StillResult,
  StreamConfig,
  VideoConfig,
  VideoFrame,
} from "./types";
import { UsageCounter, type UsageLine } from "./usage";

/** What a viewer's socket must offer (the ws package's WebSocket does) */
export interface ViewerSocket {
  send(data: string | Uint8Array): void;
  close(code?: number): void;
}

export interface SessionTiming {
  /** Turn the helper off this long after the last visible viewer */
  helperStopMs: number;
  tickMs: number;
  stillsMs: number;
  /** "Setting up" shows when the helper isn't ready after this */
  buildNoticeMs: number;
  noticeMs: number;
  usageFlushMs: number;
  /** A minute of keep-alive (tests shorten it) */
  minuteMs: number;
  /** A chat's hold: the helper stays up this long after its last call */
  chatHoldMs?: number;
  /** A chat's first action waits this long for the live picture */
  chatReadyMs?: number;
  /**
   * After a chat's pose or rotate, the most it waits for the lit screen or
   * its turn to change before it says the screen's size
   */
  chatSettleMs?: number;
  /** How often a watched simulator's lit screen is checked */
  displaysMs: number;
}

export const TIMING: SessionTiming = {
  helperStopMs: 30_000,
  tickMs: 250,
  stillsMs: 2000,
  buildNoticeMs: 1500,
  noticeMs: 4000,
  usageFlushMs: 60_000,
  minuteMs: 60_000,
  displaysMs: 2000,
};

/** After this many failed screen checks in a row, check far less often */
const DISPLAYS_FAILS_SLOW = 3;
const DISPLAYS_SLOW_MS = 30_000;

export interface SessionDeps {
  now(): number;
  macName(): string;
  ensureHelper(force?: boolean): Promise<HelperBuild>;
  startHelper(o: {
    bin: string;
    udid: string;
    developerDir: string;
    screen?: number;
  }): Promise<SimHelper>;
  /**
   * The simulator's screens (lib/sim/displays.ts); null when that can't be
   * read. Left out, the helper picks the screen itself
   */
  displays?(udid: string, developerDir: string): Promise<SimDisplay[] | null>;
  /**
   * Holds the device this way through devicectl (lib/sim/displays.ts
   * setOrientation): rotate on a helper with no turn buttons. false when it
   * failed
   */
  orient?(
    udid: string,
    held: HeldButton,
    developerDir: string
  ): Promise<boolean>;
  /** This Mac's simulators (shared for 2 s) */
  listDevices(): Promise<ListedDevice[]>;
  /** simctl io screenshot as JPEG bytes; null when it failed */
  screenshot(udid: string): Promise<Uint8Array | null>;
  shutdown(udid: string): Promise<void>;
  settings(): SimSettings;
  /** The device is in started.json */
  startedByAgentOS(udid: string): boolean;
  /**
   * Checked against simctl now, just before a shutdown: still the boot
   * AgentOS made (lib/sim/started.ts ownStarted)
   */
  ownsNow?(udid: string): Promise<boolean>;
  forgetStarted(udid: string): void;
  usage(line: UsageLine): void;
  stillLimiter: StillLimiter;
  /** The session's viewers or step changed: the link cap is worked out again */
  onChange(): void;
  /** Nobody watches and nothing is kept alive: the registry may forget it */
  onIdle(udid: string): void;
  timing?: Partial<SessionTiming>;
  /** A full-size PNG through simctl, for a chat's screenshot with no helper */
  shot?(udid: string): Promise<Uint8Array | null>;
}

/** A chat calling, with its own limits and unwatched time (lib/sim/chat-mac.ts) */
export interface ChatCaller {
  session: string;
  title: string;
  /** The hub's name, for the bar */
  hub: string;
  limiter: ChatLimiter;
  budget: UnwatchedBudget;
}

/** The only input a chat gets: atomic, nothing held across calls */
export type ChatAction =
  | { kind: "tap"; x: number; y: number }
  | {
      kind: "swipe";
      x: number;
      y: number;
      toX: number;
      toY: number;
      durationMs: number;
    }
  | { kind: "button"; name: "home" | "lock" }
  | { kind: "type"; text: string }
  /** The owner's pose buttons: only on a device with two screens */
  | { kind: "pose"; pose: ChatPose }
  /** The owner's rotate buttons, worked out from the lit screen */
  | { kind: "rotate"; direction: "left" | "right" };

export type ChatRefusal = { code: ChatCode; params?: ChatRefusalParams };
export type ChatOutcome =
  | {
      ok: true;
      /** After a pose or rotate: the screen's size now, upright, in points */
      points?: { w: number; h: number };
    }
  | ChatRefusal;
export type ChatShot =
  | {
      ok: true;
      data: Uint8Array;
      mime: "image/png" | "image/jpeg";
      width: number;
      height: number;
      unit: ShotUnit;
      scale: number;
    }
  | ChatRefusal;

interface ChatHold {
  session: string;
  title: string;
  hub: string;
  since: number;
  last: number;
  until: number;
  budget: UnwatchedBudget;
  counter: UsageCounter;
}

interface Viewer {
  id: string;
  ws: ViewerSocket;
  via: "link" | "local";
  hello: ViewerHello;
  client: SimClient;
  pref: SimPref;
  net: SimNet;
  h264Max: number;
  area: number;
  focused: boolean;
  focusedAt: number | null;
  joinedAt: number;
  lastInputAt: number | null;
  pace: PaceViewer;
  meter: RttMeter;
  /** The JPEG ladder, for a viewer in JPEG mode */
  jctl: StepController | null;
  /** Switched to JPEG after catching up too often */
  forcedJpeg: boolean;
  counter: UsageCounter;
  sentConfig: { h264: boolean; jpeg: boolean };
  lastState: string;
  lastQualityAt: number;
  gestureStart: { at: number; x: number; y: number } | null;
  lastPoint: { x: number; y: number } | null;
  /** Keys this viewer holds down: they come up when it stops driving */
  heldKeys: Set<number>;
  encodeMs: number;
  closed: boolean;
}

type Timer = ReturnType<typeof setTimeout>;

const TEXT_QUEUE_MAX = 8;
/** Keys and buttons waiting behind text, too */
const TYPING_STEPS_MAX = 40;

type TypingStep = { text: string } | { run: () => Promise<void> | undefined };
const HELD_KEYS_MAX = 16;
const TAP_MOVE_POINTS = 10;
const TAP_MS = 500;

const isSimButton = (b: string): b is SimButton =>
  (SIM_BUTTONS as readonly string[]).includes(b);

export class SimSession {
  readonly udid: string;
  device: { name: string; runtime: string | null };
  mode: SimMode = "starting";
  private deps: SessionDeps;
  private t: SessionTiming;
  private helper: SimHelper | null = null;
  private hello: Hello | null = null;
  private starting = false;
  private stopping = false;
  private viewers = new Map<string, Viewer>();
  private drive: DriveState = initialDrive();
  private pacerId: string | null = null;
  private ctl: StepController | null = null;
  private capStep = 5;
  private helperAcked = { h264: 0, jpeg: 0 };
  private newest = { h264: 0, jpeg: 0 };
  private configs: { h264: VideoConfig | null; jpeg: VideoConfig | null } = {
    h264: null,
    jpeg: null,
  };
  private lastJpeg: { frame: VideoFrame; bytes: Uint8Array } | null = null;
  private keys = new KeyLimiter();
  private notice: SimNotice | null = null;
  private noticeTimer: Timer | null = null;
  private inputOff = false;
  private recentRestarts: number[] = [];
  private timers: {
    helperStop: Timer | null;
    keepAlive: Timer | null;
    restart: Timer | null;
    stills: Timer | null;
    tick: Timer | null;
    config: Timer | null;
    build: Timer | null;
    usage: Timer | null;
  } = {
    helperStop: null,
    keepAlive: null,
    restart: null,
    stills: null,
    tick: null,
    config: null,
    build: null,
    usage: null,
  };
  private applied: StreamConfig | null = null;
  private lastConfigAt = 0;
  private stillSeq = 0;
  private stillSize: { width: number; height: number } | null = null;
  private stillBusy = false;
  /**
   * Typed text, and the keys and buttons sent while it waits, in the order
   * they came: one at a time into the helper
   */
  private textQueue: TypingStep[] = [];
  private typing = false;
  private ended = false;
  /** "lost": the helper gave up; only "Try live again" starts it */
  private lost = false;
  /** Not booted twice in a row from the helper's device event */
  private notBooted = 0;
  /** A chat using this device (step 4): the helper stays up while it holds it */
  private chatHold: ChatHold | null = null;
  /** Bumped whenever a chat loses the screen: its in-flight call is taken over */
  private chatGen = 0;
  /** Bumped only when chats are turned off (endChats) */
  private chatsOffGen = 0;
  /** The screen in points from the last helper, kept after it stops */
  private knownPts: { w: number; h: number; scale: number } | null = null;
  /** One chat action at a time on this device */
  private chatBusy = false;
  /** The screen the helper was started on, when devicectl said */
  private screen: SimDisplay | null = null;
  /** How many screens devicectl last listed; null until it has answered */
  private screenCount: number | null = null;
  /** devicectl failed to turn it once: rotate isn't offered through it again */
  private devicectlTurnFailed = false;
  private developerDir: string | null = null;
  private displaysAt = 0;
  private displaysBusy = false;
  private displaysFails = 0;

  constructor(
    udid: string,
    device: { name: string; runtime: string | null },
    deps: SessionDeps
  ) {
    this.udid = udid;
    this.device = device;
    this.deps = deps;
    this.t = { ...TIMING, ...(deps.timing ?? {}) };
  }

  // ---------- what the registry reads ----------

  hasViewer(id: string): boolean {
    return this.viewers.has(id);
  }

  get viewerCount(): number {
    return this.viewers.size;
  }

  /** The helper or the stills loop is running, or about to */
  get active(): boolean {
    return (
      this.helper !== null ||
      this.starting ||
      this.timers.stills !== null ||
      this.timers.restart !== null
    );
  }

  /** For the link cap */
  capInput(): {
    id: string;
    ceiling: number;
    h264Link: number;
    jpegLink: number[];
  } {
    let h264Link = 0;
    const jpegLink: number[] = [];
    for (const v of this.viewers.values()) {
      if (!v.pace.visible || v.via !== "link") continue;
      if (v.pace.mode === "h264" && this.mode === "live") h264Link++;
      else if (v.jctl) jpegLink.push(v.jctl.step);
    }
    return {
      id: this.udid,
      ceiling: this.ctl?.ceiling ?? 5,
      h264Link,
      jpegLink,
    };
  }

  setCap(maxStep: number): void {
    this.capStep = maxStep;
    if (this.ctl && this.ctl.setCap(maxStep, this.deps.now()))
      this.reconfigure();
  }

  /** A full-size still from the live helper; null when it isn't running */
  async still(format: "png" | "jpeg"): Promise<StillResult | null> {
    if (!this.helper || this.mode !== "live") return null;
    try {
      return await this.helper.still({ format });
    } catch {
      return null;
    }
  }

  helperPid(): number | null {
    return this.helper?.pid ?? null;
  }

  // ---------- viewers ----------

  /** A viewer said hello: it watches from now on */
  addViewer(ws: ViewerSocket, hello: ViewerHello, via: "link" | "local"): void {
    const now = this.deps.now();
    const old = this.viewers.get(hello.viewer);
    // The same page again (a reconnect): its old socket goes quietly
    if (old) this.dropViewer(old, SIM_CLOSE_NORMAL, false, true);
    const jpegOnly = !hello.codecs.includes("h264");
    const v: Viewer = {
      id: hello.viewer,
      ws,
      via,
      hello,
      client: hello.client,
      pref: hello.pref,
      net: hello.net,
      h264Max: hello.h264Max,
      area: hello.screen.w * hello.screen.h * hello.screen.dpr ** 2,
      focused: hello.visible,
      focusedAt: hello.visible ? now : null,
      joinedAt: now,
      lastInputAt: null,
      pace: {
        id: hello.viewer,
        visible: hello.visible,
        mode: jpegOnly ? "jpeg" : "h264",
        v: newPace(),
        j: newPace(),
        catchUp: true,
        catchUpTimes: [],
      },
      meter: new RttMeter(),
      jctl: null,
      forcedJpeg: false,
      counter: new UsageCounter((l) => this.deps.usage(l), {
        device: this.udid,
        name: this.device.name,
        client: hello.client,
        via,
      }),
      sentConfig: { h264: false, jpeg: false },
      lastState: "",
      lastQualityAt: 0,
      gestureStart: null,
      lastPoint: null,
      heldKeys: new Set(),
      encodeMs: 0,
      closed: false,
    };
    if (jpegOnly) v.jctl = this.newJpegCtl(v);
    this.viewers.set(v.id, v);
    this.deps.usage({
      at: now,
      device: this.udid,
      name: this.device.name,
      who: "owner",
      client: v.client,
      via,
      kind: "open",
      n: 1,
    });
    this.clear("keepAlive");
    this.driveEvent({ t: "ownerViewers", count: this.viewers.size, at: now });
    this.startTicks();
    this.repace();
    this.sendState(v, true);
    if (v.pace.visible) this.wake(v, true);
    this.deps.onChange();
  }

  private newJpegCtl(v: Viewer): StepController {
    const c = new StepController({
      ladder: "jpeg",
      pref: v.forcedJpeg ? "saver" : v.pref,
      net: v.net,
      h264Max: v.h264Max,
      now: this.deps.now(),
    });
    return c;
  }

  /** A visible viewer: the helper runs, and it gets a fresh key or the newest JPEG */
  private wake(v: Viewer, join: boolean): void {
    this.clear("helperStop");
    v.pace.catchUp = true;
    if (this.ended) return;
    if (this.mode === "live" && this.helper) {
      this.sendConfigTo(v);
      this.reconfigure();
      if (v.pace.mode === "h264") this.askKey(join);
      else this.offerNewestJpeg(v);
    } else if (this.mode === "stills") {
      if (this.stillSize) {
        this.send(
          v,
          viewerVideoConfig(
            stillsConfig(this.stillSize.width, this.stillSize.height)
          )
        );
      }
      this.offerNewestJpeg(v);
      this.startStills();
    }
    void this.ensureRunning();
  }

  /** A message from a viewer that already said hello (parsed and checked) */
  onMessage(viewerId: string, msg: ViewerMsg): void {
    const v = this.viewers.get(viewerId);
    if (!v || v.closed) return;
    const now = this.deps.now();
    switch (msg.t) {
      case "hello":
        return;
      case "ack":
        return this.onAck(v, msg.s, msg.seq, msg.decodeMs, now);
      case "sync":
        v.pace.catchUp = true;
        if (this.mode === "live") this.askKey(false);
        else this.offerNewestJpeg(v);
        return;
      case "pref":
        v.pref = msg.pref;
        if (v.jctl) {
          v.jctl = this.newJpegCtl(v);
        }
        if (this.pacerId === v.id && this.ctl) {
          this.ctl.setPref(msg.pref, v.net, this.h264MaxOf(), now);
          this.ctl.setCap(this.capStep, now);
        }
        this.reconfigure();
        this.sendState(v, true);
        return;
      case "visible": {
        const was = v.pace.visible;
        v.pace.visible = msg.visible;
        if (msg.focused && !v.focused) v.focusedAt = now;
        v.focused = msg.focused;
        this.repace();
        if (msg.visible && !was) this.wake(v, true);
        if (!msg.visible) this.maybeSleep();
        this.reconfigure();
        this.deps.onChange();
        return;
      }
      case "key":
        if (msg.action === "down" && !v.heldKeys.has(msg.usage)) {
          if (v.heldKeys.size >= HELD_KEYS_MAX) return;
        }
        return this.input(v, "key", () => {
          if (msg.action === "down") v.heldKeys.add(msg.usage);
          if (msg.action === "up") v.heldKeys.delete(msg.usage);
          return this.helper?.key(msg.usage, msg.action, msg.mods);
        });
      case "text":
        return this.typeText(v, msg.text);
      case "button":
        return this.input(v, "button", () =>
          msg.name === "rotate-left"
            ? this.turn("left")
            : msg.name === "rotate-right"
              ? this.turn("right")
              : this.helper?.button(msg.name)
        );
      case "retry":
        if (this.lost || this.mode === "stills") {
          this.lost = false;
          this.recentRestarts = [];
          this.stopStills();
          this.mode = "starting";
          this.setNotice(null);
          void this.ensureRunning();
        }
        return;
      case "ping":
        this.send(
          v,
          JSON.stringify({ t: "pong", at: msg.at } satisfies ServerMsg)
        );
        return;
      case "drive":
        // Take over is the owner touching; Hand back lets a waiting chat on
        if (msg.action === "take")
          this.driveEvent({
            t: "ownerTake",
            viewerId: v.id,
            client: v.client,
            at: now,
          });
        else this.driveEvent({ t: "ownerHandback", viewerId: v.id, at: now });
        return;
    }
  }

  /** A touch from a viewer */
  onTouch(viewerId: string, touch: ViewerTouch): void {
    const v = this.viewers.get(viewerId);
    if (!v || v.closed) return;
    if (!this.inputView().touch) return;
    const now = this.deps.now();
    const d = driveStep(this.drive, {
      t: "ownerInput",
      viewerId,
      client: v.client,
      input: touch.phase,
      at: now,
    });
    this.applyDrive(d, now);
    if (!d.forward || !this.helper) return;
    v.lastInputAt = now;
    if (touch.phase === "down") {
      v.gestureStart = { at: now, x: touch.x, y: touch.y };
      if (this.pacerId !== v.id) this.repace();
    }
    v.lastPoint = { x: touch.x, y: touch.y };
    this.helper.touch(touch.phase, touch.x, touch.y, 0);
    if (touch.phase === "up" && v.gestureStart) {
      v.counter.add(this.isTap(v.gestureStart, touch, now) ? "tap" : "swipe");
      v.gestureStart = null;
      v.lastPoint = null;
    }
  }

  private isTap(
    start: { at: number; x: number; y: number },
    end: ViewerTouch,
    now: number
  ): boolean {
    const s = this.hello?.surface;
    const scale = s?.scale || 3;
    const wPts = s ? s.width / scale : 400;
    const hPts = s ? s.height / scale : 870;
    const dx = ((end.x - start.x) / 65535) * wPts;
    const dy = ((end.y - start.y) / 65535) * hPts;
    return Math.hypot(dx, dy) < TAP_MOVE_POINTS && now - start.at < TAP_MS;
  }

  private input(
    v: Viewer,
    kind: "key" | "button",
    send: () => Promise<void> | undefined
  ): void {
    if (!this.helper || this.inputOff) return;
    const now = this.deps.now();
    const d = driveStep(this.drive, {
      t: "ownerInput",
      viewerId: v.id,
      client: v.client,
      input: kind,
      at: now,
    });
    this.applyDrive(d, now);
    if (!d.forward) return;
    v.lastInputAt = now;
    v.counter.add(kind);
    // Typed text still on its way: this key or button goes after it
    if (this.typing || this.textQueue.length) {
      if (this.textQueue.length >= TYPING_STEPS_MAX) {
        this.flashNotice({ code: "typing_full", text: SIM_TEXT.typingFull });
        return;
      }
      // A viewer that left meanwhile: its key is never pressed, so none
      // is left down with nobody to lift it
      this.textQueue.push({ run: () => (v.closed ? undefined : send()) });
      return;
    }
    send()?.catch((e) => this.onInputError(e));
  }

  private typeText(v: Viewer, text: string): void {
    if (!this.helper || this.inputOff) return;
    const now = this.deps.now();
    const d = driveStep(this.drive, {
      t: "ownerInput",
      viewerId: v.id,
      client: v.client,
      input: "text",
      at: now,
    });
    this.applyDrive(d, now);
    if (!d.forward) return;
    if (
      this.textQueue.filter((q) => "text" in q).length >= TEXT_QUEUE_MAX ||
      this.textQueue.length >= TYPING_STEPS_MAX
    ) {
      this.flashNotice({ code: "typing_full", text: SIM_TEXT.typingFull });
      return;
    }
    v.lastInputAt = now;
    v.counter.add("type", 1, Array.from(text).length);
    this.textQueue.push({ text });
    void this.pumpText();
  }

  private async pumpText(): Promise<void> {
    if (this.typing) return;
    this.typing = true;
    try {
      while (this.textQueue.length && this.helper) {
        const step = this.textQueue.shift()!;
        const done = "text" in step ? this.helper.text(step.text) : step.run();
        await done?.catch((e) => this.onInputError(e));
      }
    } finally {
      this.typing = false;
      this.textQueue = [];
    }
  }

  private onInputError(e: unknown): void {
    const code = (e as { code?: string })?.code;
    if (code === "rate_limited" || code === "busy") return;
    if (
      code === "input_failed" ||
      code === "rotate_failed" ||
      code === "timeout" ||
      code === "device_not_ready"
    )
      this.flashNotice({ code: "input_failed", text: SIM_TEXT.inputFailed });
  }

  /** A viewer's socket closed */
  removeViewer(viewerId: string, ws?: ViewerSocket): void {
    const v = this.viewers.get(viewerId);
    if (!v || (ws && v.ws !== ws)) return;
    this.dropViewer(v, null, true);
  }

  private dropViewer(
    v: Viewer,
    code: number | null,
    after: boolean,
    replaced = false
  ): void {
    if (v.closed) return;
    v.closed = true;
    const now = this.deps.now();
    this.viewers.delete(v.id);
    if (code !== null) {
      try {
        v.ws.close(code);
      } catch {
        // already gone
      }
    }
    // A finger left down on a closing viewer comes up where it was
    if (this.drive.gesture?.viewerId === v.id && v.lastPoint && this.helper) {
      this.helper.touch("up", v.lastPoint.x, v.lastPoint.y, 0);
      this.drive = { ...this.drive, gesture: null };
    }
    this.releaseKeys(v);
    // Its drive ends with it, unless the same page is back on a new socket
    if (!replaced)
      this.driveEvent({ t: "ownerViewerGone", viewerId: v.id, at: now });
    v.counter.flush(now);
    const seconds = Math.round((now - v.joinedAt) / 1000);
    this.deps.usage({
      at: now,
      device: this.udid,
      name: this.device.name,
      who: "owner",
      client: v.client,
      via: v.via,
      kind: "watch",
      n: 1,
      seconds,
      quality: this.qualityOf(v, now)?.label,
    });
    if (!after) return;
    this.driveEvent({ t: "ownerViewers", count: this.viewers.size, at: now });
    this.repace();
    this.maybeSleep();
    if (this.viewers.size === 0) this.noViewers();
    this.broadcastState();
    this.deps.onChange();
  }

  /** Every viewer is closed with these words (stop, shutdown, flag off) */
  end(
    reason: EndedReason,
    text: (v: { client: SimClient }) => string,
    only?: (v: { via: "link" | "local" }) => boolean
  ): void {
    const all = !only;
    for (const v of [...this.viewers.values()]) {
      if (only && !only(v)) continue;
      this.send(
        v,
        JSON.stringify({
          t: "ended",
          reason,
          text: text(v),
        } satisfies ServerMsg)
      );
      this.dropViewer(v, SIM_CLOSE.ended, false);
    }
    const now = this.deps.now();
    this.driveEvent({ t: "ownerViewers", count: this.viewers.size, at: now });
    if (all || this.viewers.size === 0) {
      if (all) {
        // A chat's hold ends with it: its in-flight call is taken over
        this.chatGen++;
        this.endHold(now, false);
        this.ended = true;
      }
      void this.stopHelper();
      this.stopStills();
      this.clear("restart");
      this.noViewers();
    } else {
      this.repace();
      this.maybeSleep();
      this.broadcastState();
    }
    this.deps.onChange();
  }

  // ---------- the helper ----------

  private visibleCount(): number {
    let n = 0;
    for (const v of this.viewers.values()) if (v.pace.visible) n++;
    return n;
  }

  /** Starts the helper (or the stills) when someone watches */
  async ensureRunning(): Promise<void> {
    if (this.ended || this.starting || this.helper || this.lost) return;
    if (this.timers.restart || this.timers.stills) return;
    if (!this.wantsHelper()) return;
    this.starting = true;
    this.mode = "starting";
    this.clear("build");
    this.timers.build = setTimeout(() => {
      this.timers.build = null;
      if (this.starting)
        this.setNotice({
          code: "building",
          text: SIM_TEXT.building(this.deps.macName()),
        });
    }, this.t.buildNoticeMs);
    let build: HelperBuild;
    try {
      build = await this.deps.ensureHelper();
    } catch (e) {
      build = { state: "failed", text: (e as Error).message, logTail: "" };
    }
    this.clear("build");
    if (this.ended || !this.wantsHelper()) {
      this.starting = false;
      if (this.notice?.code === "building") this.setNotice(null);
      return;
    }
    if (build.state !== "ready") {
      this.starting = false;
      return this.toStills(build);
    }
    this.developerDir = build.xcode.developerDir;
    const picked = await this.readScreen();
    this.screen = picked;
    try {
      const helper = await this.deps.startHelper({
        bin: build.bin,
        udid: this.udid,
        developerDir: build.xcode.developerDir,
        ...(picked ? { screen: picked.id } : {}),
      });
      this.starting = false;
      if (this.ended || !this.wantsHelper()) {
        void helper.stop();
        return;
      }
      this.attach(helper);
    } catch (e) {
      this.starting = false;
      this.onStartError(
        e as { reason?: string; holderPid?: number | null; text?: string }
      );
    }
  }

  private attach(helper: SimHelper): void {
    this.helper = helper;
    this.hello = helper.hello;
    if (helper.hello.surface) this.knownPts = pointsOf(helper.hello.surface);
    this.mode = "live";
    this.inputOff = !helper.hello.input.touch;
    this.helperAcked = { h264: 0, jpeg: 0 };
    this.newest = { h264: 0, jpeg: 0 };
    this.configs = { h264: null, jpeg: null };
    this.lastJpeg = null;
    this.applied = null;
    this.notBooted = 0;
    for (const v of this.viewers.values()) {
      resetPace(v.pace.v);
      resetPace(v.pace.j);
      v.pace.catchUp = true;
      v.sentConfig = { h264: false, jpeg: false };
    }
    this.stopStills();
    if (this.notice && this.notice.code !== "input_failed")
      this.setNotice(null);
    helper.on("videoConfig", (c: VideoConfig) => this.onVideoConfig(helper, c));
    helper.on("video", (f: VideoFrame) => this.onVideo(helper, f));
    helper.on("jpeg", (f: VideoFrame) => this.onJpeg(helper, f));
    helper.on("event", (e: HelperEvent) => this.onHelperEvent(helper, e));
    helper.on("inputError", (e: unknown) => this.onInputError(e));
    helper.on("exit", (x: HelperExit) => this.onExit(helper, x));
    this.repace();
    this.reconfigure(true);
    this.askKey(true);
    this.broadcastState();
    this.deps.onChange();
  }

  private onStartError(e: {
    reason?: string;
    holderPid?: number | null;
    text?: string;
  }): void {
    const mac = this.deps.macName();
    const now = this.deps.now();
    switch (e.reason) {
      case "busy": {
        this.setNotice({
          code: "busy",
          text: SIM_TEXT.busy(mac, e.holderPid ?? null),
        });
        const delay = restartDelay("busy", this.recentRestarts, now);
        this.toStillsQuiet();
        if (delay !== null) this.scheduleRestart(delay);
        return;
      }
      case "unsupported":
        return this.toStills({
          state: "unsupported",
          text: e.text ?? "",
          missing: [],
          xcode: { developerDir: "", version: "", build: "" },
        });
      case "no_device":
      case "not_booted":
        return this.shutDownOutside();
      default: {
        const delay = restartDelay("crash", this.recentRestarts, now);
        if (delay === null) return this.toLost();
        this.scheduleRestart(delay);
      }
    }
  }

  private scheduleRestart(delay: number): void {
    this.clear("restart");
    this.timers.restart = setTimeout(() => {
      this.timers.restart = null;
      this.recentRestarts.push(this.deps.now());
      this.stopStills();
      void this.ensureRunning();
    }, delay);
  }

  private onExit(helper: SimHelper, x: HelperExit): void {
    if (this.helper !== helper) return;
    this.helper = null;
    this.hello = null;
    this.textQueue = [];
    if (this.stopping || this.ended) return;
    const now = this.deps.now();
    const kind = x.kind ?? classifyExit(x.code, x.signal, x.ended);
    if (kind === "normal" && !this.wantsHelper()) return;
    if (kind === "device_gone") return this.shutDownOutside();
    if (kind === "unsupported") {
      return this.toStills({
        state: "unsupported",
        text: "",
        missing: [],
        xcode: { developerDir: "", version: "", build: "" },
      });
    }
    const delay = restartDelay(kind, this.recentRestarts, now);
    if (delay === null) return this.toLost();
    this.mode = "starting";
    this.broadcastState();
    if (this.wantsHelper()) this.scheduleRestart(delay);
  }

  private onHelperEvent(helper: SimHelper, e: HelperEvent): void {
    if (this.helper !== helper) return;
    if (e.event === "device") {
      this.notBooted = e.state === "Booted" ? 0 : this.notBooted + 1;
      if (this.notBooted >= 2) this.shutDownOutside();
    }
  }

  /**
   * The simulator was shut down by something other than AgentOS (Xcode, the
   * Simulator app, a restart): it is no longer one AgentOS started, so a
   * later boot by someone else is never stopped or shut down from here.
   */
  private shutDownOutside(): void {
    try {
      this.deps.forgetStarted(this.udid);
    } catch {
      // unreadable or unwritable: started.ts treats it as nothing started
    }
    this.end("shutdown", () =>
      SIM_TEXT.shutDown(this.device.name, this.deps.macName())
    );
  }

  private toLost(): void {
    this.lost = true;
    this.setNotice({ code: "lost", text: SIM_TEXT.lost });
    this.toStillsQuiet();
  }

  private toStills(build: HelperBuild): void {
    const mac = this.deps.macName();
    if (build.state === "unsupported") {
      this.inputOff = true;
      this.setNotice({
        code: "look_only",
        text: SIM_TEXT.lookOnly(build.xcode.version),
      });
    } else if (
      build.state === "failed" ||
      build.state === "license" ||
      build.state === "no_xcode"
    ) {
      this.setNotice({ code: "failed", text: SIM_TEXT.failed(mac) });
    }
    this.lost = true;
    this.toStillsQuiet();
  }

  private toStillsQuiet(): void {
    this.mode = "stills";
    for (const v of this.viewers.values()) {
      resetPace(v.pace.j);
      v.sentConfig = { h264: false, jpeg: false };
    }
    this.stillSize = null;
    this.startStills();
    this.broadcastState();
    this.deps.onChange();
  }

  /** The lit screen now; null when it can't be told (never throws) */
  private async readScreen(): Promise<SimDisplay | null> {
    if (!this.deps.displays || !this.developerDir) return null;
    this.displaysBusy = true;
    try {
      const list = await this.deps
        .displays(this.udid, this.developerDir)
        .catch(() => null);
      this.displaysFails = list ? 0 : this.displaysFails + 1;
      if (list) this.screenCount = list.length;
      return pickDisplay(list);
    } finally {
      this.displaysBusy = false;
      this.displaysAt = this.deps.now();
    }
  }

  /**
   * While watched or held by a chat and live, every few seconds: the lit screen moved (the
   * iPhone Duo folded or unfolded) restarts the helper on it; a new turn of
   * the same screen only goes to the viewers
   */
  private async checkScreen(now: number): Promise<void> {
    if (!this.deps.displays || this.displaysBusy || this.starting) return;
    // A chat holding it with nobody watching needs the lit screen too
    if (!this.helper || this.mode !== "live" || !this.wantsHelper()) return;
    const every =
      this.displaysFails >= DISPLAYS_FAILS_SLOW
        ? DISPLAYS_SLOW_MS
        : this.t.displaysMs;
    if (now - this.displaysAt < every) return;
    const helper = this.helper;
    const picked = await this.readScreen();
    if (!picked || this.helper !== helper || this.ended) return;
    if (picked.id !== this.screen?.id) return this.switchScreen();
    if (picked.turn !== this.screen.turn) {
      this.screen = picked;
      this.broadcastState();
    }
  }

  /**
   * The helper stops and starts again, on the screen that is lit now. The
   * sockets stay open: attach sends each viewer a new config and key picture
   */
  private async switchScreen(): Promise<void> {
    if (this.starting || !this.helper) return;
    // Held while the old helper lets go of the device's lock
    this.starting = true;
    this.mode = "starting";
    this.broadcastState();
    try {
      await this.stopHelper();
    } finally {
      this.starting = false;
    }
    if (this.viewers.size === 0 && !this.chatHeldNow()) return this.maybeIdle();
    await this.ensureRunning();
  }

  private async stopHelper(): Promise<void> {
    const h = this.helper;
    if (!h) return;
    this.stopping = true;
    this.helper = null;
    this.hello = null;
    try {
      await h.stop();
    } finally {
      this.stopping = false;
    }
  }

  /** Nobody visible: pictures off at once, the helper stops after a while */
  private maybeSleep(): void {
    if (this.visibleCount() > 0) return;
    this.reconfigure();
    this.stopStills();
    // A chat holds it: the helper stays for its next call
    if (this.chatHeldNow()) return;
    if (this.helper && !this.timers.helperStop) {
      this.timers.helperStop = setTimeout(() => {
        this.timers.helperStop = null;
        if (!this.wantsHelper()) {
          void this.stopHelper().then(() => {
            if (this.viewers.size === 0) this.maybeIdle();
          });
        }
      }, this.t.helperStopMs);
    }
  }

  private noViewers(): void {
    // A chat holds it: the ticks end its hold, which comes back here
    if (this.chatHeldNow()) return;
    this.stopTicks();
    const now = this.deps.now();
    for (const v of this.viewers.values()) v.counter.flush(now);
    this.clear("usage");
    // Keep-alive: a simulator AgentOS started shuts down after a while
    this.startKeepAlive();
    this.maybeIdle();
  }

  /** Starts the keep-alive countdown for a device AgentOS started (no viewers) */
  startKeepAlive(): void {
    if (this.viewers.size > 0 || this.timers.keepAlive || this.ended) return;
    if (!this.deps.startedByAgentOS(this.udid)) return;
    const minutes = this.deps.settings().keepMinutes;
    if (!minutes) return;
    this.timers.keepAlive = setTimeout(() => {
      this.timers.keepAlive = null;
      if (this.viewers.size > 0) return;
      // A chat is using it: the countdown starts again after its hold
      if (this.chatHeldNow()) return;
      void (async () => {
        await this.stopHelper();
        this.stopStills();
        const ours = this.deps.ownsNow
          ? await this.deps.ownsNow(this.udid).catch(() => false)
          : this.deps.startedByAgentOS(this.udid);
        if (ours && this.viewers.size === 0) {
          await this.deps.shutdown(this.udid).catch(() => {});
          this.deps.forgetStarted(this.udid);
        }
        this.maybeIdle();
      })();
    }, minutes * this.t.minuteMs);
  }

  private maybeIdle(): void {
    if (this.viewers.size > 0) return;
    if (this.chatHeldNow()) return;
    if (
      this.helper ||
      this.starting ||
      this.timers.keepAlive ||
      this.timers.helperStop
    )
      return;
    this.clear("restart");
    this.stopStills();
    this.deps.onIdle(this.udid);
  }

  /** The registry forgets this session: nothing of it keeps running */
  dispose(): void {
    this.endHold(this.deps.now(), false);
    for (const k of Object.keys(this.timers) as (keyof SimSession["timers"])[])
      this.clear(k);
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    void this.stopHelper();
  }

  /** Stops the helper now, for a stop or a service shutdown */
  async shutdownHelper(): Promise<void> {
    this.clear("helperStop");
    await this.stopHelper();
  }

  private clear(k: keyof SimSession["timers"]): void {
    const t = this.timers[k];
    if (t) {
      clearTimeout(t);
      clearInterval(t);
    }
    this.timers[k] = null;
  }

  // ---------- pictures ----------

  private send(v: Viewer, data: string | Uint8Array): void {
    if (v.closed) return;
    try {
      v.ws.send(data);
    } catch {
      // the close handler removes it
    }
  }

  private onVideoConfig(helper: SimHelper, c: VideoConfig): void {
    if (this.helper !== helper) return;
    this.configs[c.stream] = c;
    for (const v of this.viewers.values()) {
      v.sentConfig[c.stream] = false;
      if (c.stream === "h264") v.pace.catchUp = true;
      if (v.pace.visible && v.pace.mode === c.stream) this.sendConfigTo(v);
    }
  }

  private sendConfigTo(v: Viewer): void {
    const stream = v.pace.mode;
    const c = this.configs[stream];
    if (!c || v.sentConfig[stream]) return;
    v.sentConfig[stream] = true;
    this.send(v, viewerVideoConfig(c));
  }

  private window(): number {
    return h264Step(this.ctl?.step ?? 4).window;
  }

  private onVideo(helper: SimHelper, f: VideoFrame): void {
    if (this.helper !== helper) return;
    const now = this.deps.now();
    this.newest.h264 = f.seq;
    this.ctl?.onFrame(now);
    let bytes: Uint8Array | null = null;
    const w = this.window();
    let pacerTook = false;
    for (const v of this.viewers.values()) {
      if (v.pace.mode !== "h264" || !v.pace.visible) continue;
      if (!v.sentConfig.h264) this.sendConfigTo(v);
      const o = offerH264(v.pace, f, w, now);
      if (o === "sent") {
        bytes ??= viewerVideo(f);
        v.encodeMs = f.encodeUs / 1000;
        this.send(v, bytes);
        if (v.id === this.pacerId) pacerTook = true;
      } else if (o === "catch_up") {
        this.caughtUp(v, now);
      }
    }
    if (!pacerTook) this.ackHelperH264();
  }

  /** A viewer fell behind: a key for it, or JPEG after the third time */
  private caughtUp(v: Viewer, now: number): void {
    if (
      noteCatchUp(v.pace, now) &&
      v.id !== this.pacerId &&
      v.hello.codecs.includes("jpeg")
    ) {
      v.pace.mode = "jpeg";
      v.forcedJpeg = true;
      v.jctl = this.newJpegCtl(v);
      v.pace.catchUp = false;
      this.repace();
      this.reconfigure();
      this.sendConfigTo(v);
      this.offerNewestJpeg(v);
      this.sendState(v, true);
      this.deps.onChange();
      return;
    }
    this.askKey(false);
  }

  private ackHelperH264(): void {
    const pacer = this.pacerId ? this.viewers.get(this.pacerId) : undefined;
    const target = helperAckTarget(
      pacer && pacer.pace.mode === "h264" && pacer.pace.visible
        ? pacer.pace.v
        : null,
      this.newest.h264,
      this.helperAcked.h264
    );
    if (target !== null && this.helper) {
      this.helperAcked.h264 = target;
      this.helper.ack("h264", target);
    }
  }

  private jpegWindow(v: Viewer): number {
    if (this.mode === "stills") return 1;
    return jpegStep(v.jctl?.step ?? 1).window;
  }

  private onJpeg(helper: SimHelper, f: VideoFrame): void {
    if (this.helper !== helper) return;
    const now = this.deps.now();
    this.newest.jpeg = f.seq;
    const bytes = viewerVideo(f);
    this.lastJpeg = { frame: f, bytes };
    let taken = false;
    for (const v of this.viewers.values()) {
      if (v.pace.mode !== "jpeg") continue;
      v.jctl?.onFrame(now);
      if (!v.sentConfig.jpeg) this.sendConfigTo(v);
      if (offerJpeg(v.pace, f.seq, this.jpegWindow(v), now)) {
        v.encodeMs = f.encodeUs / 1000;
        this.send(v, bytes);
        taken = true;
      }
    }
    if (!taken && f.seq > this.helperAcked.jpeg) {
      this.helperAcked.jpeg = f.seq;
      helper.ack("jpeg", f.seq);
    }
  }

  private offerNewestJpeg(v: Viewer): void {
    const j = this.lastJpeg;
    if (!j) return;
    const any = this.mode === "stills";
    if (!any && v.pace.mode !== "jpeg") return;
    if (
      offerJpeg(v.pace, j.frame.seq, this.jpegWindow(v), this.deps.now(), any)
    )
      this.send(v, j.bytes);
  }

  private askKey(join: boolean): void {
    if (!this.helper || this.mode !== "live") return;
    if (!this.keys.allow(this.deps.now(), join)) return;
    this.helper.keyFrame().catch(() => {});
  }

  private onAck(
    v: Viewer,
    s: "v" | "j",
    seq: number,
    decodeMs: number,
    now: number
  ): void {
    const pace = s === "v" ? v.pace.v : v.pace.j;
    const sentAt = ackPace(pace, seq, now);
    if (sentAt === null) return;
    v.meter.add(now, now - sentAt - decodeMs, decodeMs, v.encodeMs);
    if (s === "v") {
      if (v.id === this.pacerId) {
        this.ackHelperH264();
        if (this.ctl) {
          const ch = this.ctl.check(now, v.meter, oldestAge(v.pace.v, now));
          if (ch) this.reconfigure();
        }
      }
    } else {
      if (this.helper && this.mode === "live" && seq > this.helperAcked.jpeg) {
        this.helperAcked.jpeg = seq;
        this.helper.ack("jpeg", seq);
      }
      if (v.jctl && this.mode === "live") {
        if (v.jctl.check(now, v.meter, oldestAge(v.pace.j, now)))
          this.reconfigure();
      }
      this.offerNewestJpeg(v);
    }
    this.maybeQuality(v, now);
  }

  // ---------- pacing and config ----------

  private h264MaxOf(): number {
    let max = 0;
    for (const v of this.viewers.values()) {
      if (!v.pace.visible || v.pace.mode !== "h264") continue;
      if (v.h264Max !== 0)
        max = max === 0 ? v.h264Max : Math.min(max, v.h264Max);
    }
    return max;
  }

  private repace(): void {
    const now = this.deps.now();
    const id = choosePacer(
      [...this.viewers.values()].map((v) => ({
        id: v.id,
        visible: v.pace.visible,
        mode: v.pace.mode,
        lastInputAt: v.lastInputAt,
        focused: v.focused,
        focusedAt: v.focusedAt,
        area: v.area,
        joinedAt: v.joinedAt,
      })),
      now
    );
    if (id === this.pacerId) return;
    this.pacerId = id;
    const p = id ? this.viewers.get(id)! : null;
    if (p) {
      if (!this.ctl) {
        this.ctl = new StepController({
          ladder: "h264",
          pref: p.pref,
          net: p.net,
          h264Max: this.h264MaxOf(),
          now,
        });
        this.ctl.setCap(this.capStep, now);
      } else if (this.ctl.pref !== p.pref) {
        this.ctl.setPref(p.pref, p.net, this.h264MaxOf(), now);
        this.ctl.setCap(this.capStep, now);
      }
    }
    // The old pacer's pictures no longer hold the helper back
    this.ackHelperH264();
    this.reconfigure();
  }

  /** The helper's settings for who watches now; sent on a change, at most every 100 ms */
  private reconfigure(force = false): void {
    if (!this.helper || this.mode !== "live") return;
    const cfg = this.streamConfig();
    const same =
      this.applied && JSON.stringify(this.applied) === JSON.stringify(cfg);
    if (same && !force) return;
    const wait = this.lastConfigAt + 100 - this.deps.now();
    if (wait > 0 && !force) {
      if (!this.timers.config)
        this.timers.config = setTimeout(() => {
          this.timers.config = null;
          this.reconfigure();
        }, wait);
      return;
    }
    this.applied = cfg;
    this.lastConfigAt = this.deps.now();
    this.helper.configure(cfg).catch(() => {});
  }

  private streamConfig(): StreamConfig {
    let h264 = false;
    let jStep = -1;
    for (const v of this.viewers.values()) {
      if (!v.pace.visible) continue;
      if (v.pace.mode === "h264") h264 = true;
      else jStep = Math.max(jStep, v.jctl?.step ?? 1);
    }
    const st = h264Step(this.ctl?.step ?? 4);
    const sizeSt = h264Step(this.ctl?.sizeStep ?? 4);
    const max = this.h264MaxOf();
    let side = sizeSt.side;
    if (max) side = side === 0 ? max : Math.min(side, max);
    const j = jpegStep(jStep < 0 ? 1 : jStep);
    return {
      maxLongSide: side,
      h264,
      maxFps: st.fps,
      bitrate: st.bitrate,
      window: st.window,
      encoder: "auto",
      refine: st.refine,
      forceKey: false,
      keyIntervalS: 0,
      jpeg: jStep >= 0,
      jpegFps: j.fps,
      jpegLongSide: j.side,
      jpegQuality: j.quality,
      jpegWindow: j.window,
    };
  }

  // ---------- still pictures ----------

  private startStills(): void {
    if (this.mode !== "stills" || this.timers.stills || this.ended) return;
    if (this.visibleCount() === 0) return;
    const shoot = () => void this.shootStill();
    this.timers.stills = setInterval(shoot, this.t.stillsMs);
    shoot();
  }

  private stopStills(): void {
    this.clear("stills");
  }

  private async shootStill(): Promise<void> {
    if (this.stillBusy || this.visibleCount() === 0) return;
    const now = this.deps.now();
    if (!this.deps.stillLimiter.allow(now)) return;
    // Nobody has room: don't take one
    const room = [...this.viewers.values()].some(
      (v) => v.pace.visible && hasRoom(v.pace.j, 1)
    );
    if (!room) return;
    this.stillBusy = true;
    let data: Uint8Array | null = null;
    try {
      data = await this.deps.screenshot(this.udid);
    } finally {
      this.stillBusy = false;
    }
    if (!data || this.mode !== "stills") return;
    const size = jpegSize(data);
    if (!size) return;
    const seq = ++this.stillSeq;
    const at = this.deps.now();
    const frame = jpegViewerFrame(
      seq,
      data,
      size.width,
      size.height,
      at * 1000
    );
    const bytes = viewerVideo(frame);
    const changed =
      !this.stillSize ||
      this.stillSize.width !== size.width ||
      this.stillSize.height !== size.height;
    this.stillSize = size;
    this.lastJpeg = { frame, bytes };
    const cfg = viewerVideoConfig(stillsConfig(size.width, size.height));
    for (const v of this.viewers.values()) {
      if (!v.pace.visible) continue;
      if (changed || !v.sentConfig.jpeg) {
        v.sentConfig.jpeg = true;
        this.send(v, cfg);
      }
      if (offerJpeg(v.pace, seq, 1, at, true)) this.send(v, bytes);
    }
  }

  // ---------- a chat using the simulator (step 4) ----------

  private holdMs(): number {
    return this.t.chatHoldMs ?? CHAT_IDLE_MS;
  }

  /** A chat holds this device now (its last call was within the hold) */
  chatHeldNow(): boolean {
    return !!this.chatHold && this.deps.now() < this.chatHold.until;
  }

  /** Who holds it, for the chat tools' list; null when no chat does */
  chatHolder(): { session: string; title: string; last: number } | null {
    const h = this.chatHold;
    return h && this.deps.now() < h.until
      ? { session: h.session, title: h.title, last: h.last }
      : null;
  }

  /** The helper is wanted: someone watches, or a chat holds the device */
  private wantsHelper(): boolean {
    return this.visibleCount() > 0 || this.chatHeldNow();
  }

  /** The chat's hold starts or goes on: the helper and the ticks stay */
  private hold(c: ChatCaller, now: number): void {
    const h = this.chatHold;
    if (h && h.session !== c.session) this.endHold(now, false);
    if (!this.chatHold) {
      this.chatHold = {
        session: c.session,
        title: c.title,
        hub: c.hub,
        since: now,
        last: now,
        until: now + this.holdMs(),
        budget: c.budget,
        counter: new UsageCounter((l) => this.deps.usage(l), {
          device: this.udid,
          name: this.device.name,
          client: null,
          via: "link",
          who: "chat",
          chat: { session: c.session, title: c.title, hub: c.hub },
        }),
      };
    }
    const cur = this.chatHold!;
    // Every moment a chat holds the device counts, driving or only looking
    cur.budget.note(now, true, this.visibleCount() > 0, this.holdMs());
    cur.last = now;
    cur.until = now + this.holdMs();
    // Being used: no keep-alive countdown and no helper stop meanwhile
    this.clear("keepAlive");
    this.clear("helperStop");
    this.startTicks();
  }

  /** A chat's hold ends: its counts and its time go in the log */
  private endHold(now: number, settle = true, why?: ChatEndWhy): void {
    const h = this.chatHold;
    if (!h) return;
    this.chatHold = null;
    h.counter.flush(now);
    this.deps.usage({
      at: now,
      device: this.udid,
      name: this.device.name,
      who: "chat",
      client: null,
      via: "link",
      kind: "hold",
      n: 1,
      seconds: Math.max(1, Math.round((h.last - h.since) / 1000)),
      chat: { session: h.session, title: h.title, hub: h.hub },
      ...(why && why !== "done" ? { why } : {}),
    });
    this.driveEvent({
      t: "chatEnded",
      sessionId: h.session,
      title: h.title,
      at: now,
      ...(why ? { why } : {}),
    });
    if (!settle) return;
    this.maybeSleep();
    if (this.viewers.size === 0) this.noViewers();
  }

  /**
   * Every chat stops here at once (the switch went off, the hub's word or
   * the flag): its drive ends, anything in flight is cancelled, its hold ends
   */
  endChats(): void {
    const now = this.deps.now();
    this.driveEvent({ t: "driveSwitchOff", at: now });
    this.chatGen++;
    this.chatsOffGen++;
    this.endHold(now, true, "off");
  }

  private refuse(code: ChatCode, params?: ChatRefusalParams): ChatRefusal {
    return params ? { code, params } : { code };
  }

  /**
   * A chat's call lost the screen while it waited: chats were turned off,
   * or the owner (or the chat's own end) took it; null when it still has it
   */
  private lostWhileWaiting(
    gen: number,
    offGen: number,
    at: number
  ): ChatRefusal | null {
    if (offGen !== this.chatsOffGen) return this.refuse("chats_off");
    if (gen !== this.chatGen)
      return this.refuse("taken_over", {
        retryS: retryS(this.drive, "owner_hold", at),
      });
    return null;
  }

  /** The driving lock's answer to a chat, in the chat tools' codes */
  private driveRefusal(
    c: ChatCaller,
    refusal: NonNullable<ReturnType<typeof driveStep>["refuse"]>,
    now: number
  ): ChatRefusal {
    const wait = retryS(this.drive, refusal, now);
    if (refusal === "owner_driving" || refusal === "owner_hold") {
      this.driveEvent({
        t: "chatWait",
        sessionId: c.session,
        waiting: true,
        title: c.title,
        at: now,
      });
      return this.refuse(refusal, { retryS: wait });
    }
    if (refusal === "busy_other_chat")
      return this.refuse("other_chat", {
        retryS: wait,
        device: this.device.name,
      });
    return this.refuse("no_touch", { device: this.device.name });
  }

  /** Another chat holds this device: the first keeps it until it is idle */
  private otherChat(c: ChatCaller, now: number): ChatRefusal | null {
    const h = this.chatHold;
    if (!h || h.session === c.session || now >= h.until) return null;
    return this.refuse("other_chat", {
      retryS: Math.max(1, Math.ceil((h.until - now) / 1000)),
      device: this.device.name,
    });
  }

  /**
   * The chat's unwatched time, one total per chat on this Mac (every device
   * counts toward it). Once it is used up the chat's hold ends at once, so
   * the keep-alive and other chats are free again
   */
  private unwatched(c: ChatCaller, now: number): ChatRefusal | null {
    if (this.chatHold?.session === c.session && now < this.chatHold.until)
      c.budget.note(now, true, this.visibleCount() > 0, this.holdMs());
    else c.budget.note(now, false, this.visibleCount() > 0, 0);
    const budget = c.budget.check(now);
    if (!("code" in budget)) return null;
    if (this.chatHold?.session === c.session && !this.chatBusy)
      this.endHold(now, true, "unwatched");
    return this.refuse("unwatched", {
      minutes: budget.minutes,
      device: this.device.name,
    });
  }

  /**
   * A chat opening or installing an app: it changes what is on the screen,
   * so it goes through the same lock as a tap. Refused while the owner
   * drives, within the hold after their input, after they typed and while
   * their typing goes in, while another chat holds the device, and once the
   * unwatched time is used up. The chat then drives (the owner's bar names
   * it) for as long as the work takes. run gets a recheck to call just
   * before the step that changes the screen: the owner may have come
   */
  async chatApp<T extends object>(
    c: ChatCaller,
    run: (recheck: () => ChatRefusal | null) => Promise<T | ChatRefusal>
  ): Promise<T | ChatRefusal> {
    let now = this.deps.now();
    if (this.ended) return this.refuse("not_running");
    const other = this.otherChat(c, now);
    if (other) return other;
    const ev = {
      t: "chatInput" as const,
      sessionId: c.session,
      title: c.title,
      hubName: c.hub,
      canDrive: true,
    };
    const typing = () => this.typing || this.textQueue.length > 0;
    const lookFirst = (at: number): ChatRefusal | null => {
      const d = driveStep(this.drive, { ...ev, at });
      if (d.refuse) return this.driveRefusal(c, d.refuse, at);
      const look = chatLook(this.drive, at, typing());
      if ("refuse" in look) {
        this.driveEvent({
          t: "chatWait",
          sessionId: c.session,
          waiting: true,
          title: c.title,
          at,
        });
        return this.refuse(look.refuse, { retryS: look.retryS });
      }
      return null;
    };
    const first = lookFirst(now);
    if (first) return first;
    const unwatched = this.unwatched(c, now);
    if (unwatched) return unwatched;
    if (this.chatBusy) return this.refuse("busy", { retryS: 1 });
    this.chatBusy = true;
    try {
      this.hold(c, now);
      now = this.deps.now();
      const d = driveStep(this.drive, { ...ev, at: now });
      if (d.refuse) return this.driveRefusal(c, d.refuse, now);
      this.applyDrive(d, now);
      const gen = this.chatGen;
      const offGen = this.chatsOffGen;
      const recheck = (): ChatRefusal | null => {
        const at = this.deps.now();
        const lost = this.lostWhileWaiting(gen, offGen, at);
        if (lost) return lost;
        const dr = this.drive.driver;
        if (dr.kind !== "chat" || dr.sessionId !== c.session)
          return this.refuse("taken_over", {
            retryS: retryS(this.drive, "owner_hold", at),
          });
        const look = chatLook(this.drive, at, typing());
        return "refuse" in look
          ? this.refuse(look.refuse, { retryS: look.retryS })
          : null;
      };
      const out = await run(recheck);
      const after = this.deps.now();
      if (this.chatHold?.session === c.session) {
        this.chatHold.last = after;
        this.chatHold.until = after + this.holdMs();
      }
      const dr = this.drive.driver;
      if (dr.kind === "chat" && dr.sessionId === c.session)
        this.applyDrive(driveStep(this.drive, { ...ev, at: after }), after);
      return out;
    } finally {
      this.chatBusy = false;
    }
  }

  /** Waits for the live helper; the refusal when it isn't there */
  private async chatReady(): Promise<ChatRefusal | null> {
    if (!this.helper || this.mode !== "live") {
      void this.ensureRunning();
      const end = this.deps.now() + (this.t.chatReadyMs ?? CHAT_READY_WAIT_MS);
      while (
        (!this.helper || this.mode !== "live") &&
        !this.lost &&
        this.mode !== "stills" &&
        !this.ended &&
        this.deps.now() < end
      )
        await new Promise((r) => setTimeout(r, 50));
    }
    if (this.helper && this.mode === "live") return null;
    if (this.mode === "starting" && !this.lost && !this.ended)
      return this.refuse("getting_ready", {
        retryS: 5,
        device: this.device.name,
      });
    return this.refuse("no_touch", { device: this.device.name });
  }

  /**
   * A chat's tap, swipe, press or typing, through the same driving lock the
   * owner's pages use. The owner always wins: their input ends the chat's
   * drive and cancels this call (answered "taken_over")
   */
  async chatAct(c: ChatCaller, a: ChatAction): Promise<ChatOutcome> {
    let now = this.deps.now();
    if (this.ended) return this.refuse("not_running");
    const other = this.otherChat(c, now);
    if (other) return other;
    const ev = {
      t: "chatInput" as const,
      sessionId: c.session,
      title: c.title,
      hubName: c.hub,
      canDrive: true,
    };
    // The lock first, without taking it: a refused chat starts nothing
    const look = driveStep(this.drive, { ...ev, at: now });
    if (look.refuse) return this.driveRefusal(c, look.refuse, now);
    // Never while the owner's typed text still goes in, even after Hand
    // back: a tap could move the rest of it into another field
    const ownerTyping = () => this.typing || this.textQueue.length > 0;
    const waitTyping = (at: number): ChatOutcome => {
      this.driveEvent({
        t: "chatWait",
        sessionId: c.session,
        waiting: true,
        title: c.title,
        at,
      });
      return this.refuse("owner_hold", { retryS: 5 });
    };
    if (ownerTyping()) return waitTyping(now);
    const kind = a.kind === "type" ? "type" : "action";
    const chars = a.kind === "type" ? Array.from(a.text).length : 0;
    const lim = c.limiter.check(kind, now, chars);
    if ("code" in lim)
      return this.refuse(lim.code, {
        retryS: lim.retryS,
        ...(lim.minutes ? { minutes: lim.minutes } : {}),
      });
    const unwatched = this.unwatched(c, now);
    if (unwatched) return unwatched;
    if (this.chatBusy) return this.refuse("busy", { retryS: 1 });
    this.chatBusy = true;
    try {
      this.hold(c, now);
      // Read before the wait: chats turned off meanwhile end this call
      const offGen = this.chatsOffGen;
      const ready = await this.chatReady();
      if (offGen !== this.chatsOffGen) return this.refuse("chats_off");
      if (ready) return ready;
      const input = this.inputView();
      if (
        ((a.kind === "tap" || a.kind === "swipe") && !input.touch) ||
        (a.kind === "type" && !input.text)
      )
        return this.refuse("no_touch", { device: this.device.name });
      // A button this helper doesn't have: the rest still works
      if (a.kind === "button" && !input.buttons.includes(a.name))
        return this.refuse("no_button", { device: this.device.name });
      // The owner's pose and rotate buttons, with the panel's own checks
      // (inputView): a pose only on a device with two screens, rotate only
      // when the helper has all three ways to hold it or devicectl turns it
      if (a.kind === "pose" && !mayFold(this.screenCount))
        return this.refuse("no_pose", { device: this.device.name });
      // A foldable the helper can't fold: only Xcode's Device Hub gives
      // a simulator its fold control
      if (
        a.kind === "pose" &&
        this.screenCount !== null &&
        !input.buttons.includes(`pose-${a.pose}`)
      )
        return this.refuse("no_pose_here", { device: this.device.name });
      if (
        a.kind === "rotate" &&
        !input.buttons.includes(`rotate-${a.direction}`)
      )
        return this.refuse("no_rotate_here", { device: this.device.name });
      const panelButton: SimButton | null =
        a.kind === "pose"
          ? (`pose-${a.pose}` as const)
          : a.kind === "rotate"
            ? (`rotate-${a.direction}` as const)
            : null;
      if (panelButton && !input.buttons.includes(panelButton))
        return this.refuse("no_button", { device: this.device.name });
      const surface = this.hello?.surface;
      const pts = surface ? pointsOf(surface) : null;
      let send: () => Promise<void>;
      // Where it lands, for the owner's watching pages (a ring there)
      let mark: SimMarkMsg | null = null;
      if (a.kind === "tap" || a.kind === "swipe") {
        if (!pts) return this.refuse("no_touch", { device: this.device.name });
        // The chat's points are on the upright picture its screenshot gave
        const turn = this.screen?.turn ?? 0;
        const norm = (x: number, y: number) => {
          const u = unturnPoint(x, y, pts, turn);
          return u ? toNorm(u.x, u.y, pts) : null;
        };
        const p1 = norm(a.x, a.y);
        const p2 = a.kind === "swipe" ? norm(a.toX, a.toY) : p1;
        if (!p1 || !p2)
          return this.refuse("off_screen", {
            device: this.device.name,
            points: uprightPoints(pts, turn),
          });
        const spec =
          a.kind === "tap" ? tapSpec(p1) : swipeSpec(p1, p2, a.durationMs);
        mark = chatMark(a.kind, spec);
        send = () => this.helper!.swipe(spec);
      } else if (a.kind === "button") {
        send = () => this.helper!.button(a.name, "press");
      } else if (a.kind === "pose") {
        // What the panel's pose button sends: the pose by its fixed name
        const name = `pose-${a.pose}` as const;
        send = () => this.helper!.button(name, "press");
      } else if (a.kind === "rotate") {
        // What the panel's rotate button sends: the way to hold the device,
        // worked out from the lit screen when it is pressed (onMessage)
        const direction = a.direction;
        send = () => this.turn(direction);
      } else {
        send = () => this.helper!.text(a.text);
      }
      // The lock now, after the wait: the owner may have come meanwhile
      now = this.deps.now();
      const d = driveStep(this.drive, { ...ev, at: now });
      if (d.refuse) return this.driveRefusal(c, d.refuse, now);
      if (ownerTyping()) return waitTyping(now);
      this.applyDrive(d, now);
      c.limiter.take(kind, now, chars);
      const gen = this.chatGen;
      const before = this.screen
        ? { id: this.screen.id, turn: this.screen.turn }
        : null;
      let failed: string | null = null;
      if (mark) this.markViewers(mark);
      try {
        await send();
      } catch (e) {
        failed = (e as { code?: string })?.code ?? "internal";
      }
      const after = this.deps.now();
      if (this.chatHold?.session === c.session) {
        this.chatHold.last = after;
        this.chatHold.until = after + this.holdMs();
      }
      const lost = this.lostWhileWaiting(gen, offGen, after);
      if (lost) return lost;
      const dr = this.drive.driver;
      if (dr.kind !== "chat" || dr.sessionId !== c.session)
        return this.refuse("taken_over", {
          retryS: retryS(this.drive, "owner_hold", after),
        });
      // Nothing was pressed: the chat lets go, so the owner's next touch
      // works at once instead of only taking over
      if (failed) this.driveEvent({ t: "chatEnded", sessionId: c.session });
      if (failed === "rate_limited") return this.refuse("rate", { retryS: 1 });
      if (failed === "busy") return this.refuse("busy", { retryS: 1 });
      if (failed === "rotate_failed")
        return this.refuse("rotate_failed", { device: this.device.name });
      if (failed) return this.refuse("no_touch", { device: this.device.name });
      // Its drive goes on from when the input ended
      this.applyDrive(driveStep(this.drive, { ...ev, at: after }), after);
      const counter = this.chatHold?.counter;
      if (counter) {
        if (a.kind === "type") counter.add("type", 1, chars);
        // Counted as the owner's pose and rotate are: a button press
        else if (a.kind === "pose" || a.kind === "rotate")
          counter.add("button");
        else counter.add(a.kind);
      }
      if (a.kind === "pose" || a.kind === "rotate") {
        const points = await this.afterTurn(before);
        if (this.chatHold?.session === c.session) {
          const at = this.deps.now();
          this.chatHold.last = at;
          this.chatHold.until = at + this.holdMs();
        }
        return points ? { ok: true, points } : { ok: true };
      }
      return { ok: true };
    } finally {
      this.chatBusy = false;
    }
  }

  /**
   * After a chat's pose or rotate: waits (at most chatSettleMs) for the lit
   * screen or its turn to change, moves the helper to a newly lit screen the
   * way the owner's screen check does (checkScreen, switchScreen), and gives
   * the screen's size now, upright, in points: the size the chat's next
   * screenshot and taps use. null when it can't be told. Without devicectl
   * nothing is waited for
   */
  private async afterTurn(
    before: { id: number; turn: number } | null
  ): Promise<{ w: number; h: number } | null> {
    if (before && this.deps.displays) {
      const end =
        this.deps.now() + (this.t.chatSettleMs ?? CHAT_TURN_SETTLE_MS);
      const step = Math.min(250, this.t.displaysMs);
      const pause = () => new Promise((r) => setTimeout(r, step));
      while (!this.ended && this.deps.now() < end) {
        // A switch under way (this loop's or the owner's screen check)
        if (this.starting || !this.helper || this.mode !== "live") {
          await pause();
          continue;
        }
        if (
          this.screen &&
          (this.screen.id !== before.id || this.screen.turn !== before.turn)
        )
          break;
        if (this.displaysBusy) {
          await pause();
          continue;
        }
        const helper = this.helper;
        const picked = await this.readScreen();
        if (picked && this.helper === helper && !this.ended) {
          if (picked.id !== this.screen?.id) {
            await this.switchScreen();
            continue;
          }
          if (picked.turn !== this.screen?.turn) {
            this.screen = picked;
            this.broadcastState();
            break;
          }
        }
        await pause();
      }
    }
    if (!this.helper || this.mode !== "live") await this.chatReady();
    const surface = this.hello?.surface;
    if (!surface || !this.helper || this.mode !== "live") return null;
    const up = uprightPoints(pointsOf(surface), this.screen?.turn ?? 0);
    return { w: up.w, h: up.h };
  }

  /**
   * A chat's screenshot, at point size so its taps land on what it sees.
   * Never while the owner drives, within the hold after their input, after
   * they typed, or while their typing still goes in: a chat can't read what
   * the owner types. Checked again once the picture is taken
   */
  async chatShot(c: ChatCaller): Promise<ChatShot> {
    const now = this.deps.now();
    if (this.ended) return this.refuse("not_running");
    const other = this.otherChat(c, now);
    if (other) return other;
    const typing = () => this.typing || this.textQueue.length > 0;
    const look = chatLook(this.drive, now, typing());
    if ("refuse" in look) {
      this.driveEvent({
        t: "chatWait",
        sessionId: c.session,
        waiting: true,
        title: c.title,
        at: now,
      });
      return this.refuse(look.refuse, { retryS: look.retryS });
    }
    const lim = c.limiter.check("shot", now);
    if ("code" in lim) return this.refuse(lim.code, { retryS: lim.retryS });
    // Looking holds the device too: it counts toward the unwatched time
    const unwatched = this.unwatched(c, now);
    if (unwatched) return unwatched;
    if (this.chatBusy) return this.refuse("busy", { retryS: 1 });
    this.chatBusy = true;
    try {
      this.hold(c, now);
      c.limiter.take("shot", now);
      // Read before every wait: chats turned off meanwhile get no picture
      const offGen = this.chatsOffGen;
      // The live picture's size is the one taps use: the helper first, as
      // a tap brings it up (a refusal falls through to simctl's still)
      if (!this.helper || this.mode !== "live") await this.chatReady();
      if (offGen !== this.chatsOffGen) return this.refuse("chats_off");
      // Stood upright the way the viewers turn it; the chat's taps are
      // turned back the same way (chatAct)
      const turn = this.screen?.turn ?? 0;
      let shot: Extract<ChatShot, { ok: true }> | null = null;
      const surface = this.hello?.surface;
      if (this.helper && this.mode === "live" && surface) {
        const long = shotLongSide(pointsOf(surface));
        const take = async (format: "png" | "jpeg") => {
          try {
            return await this.helper!.still(
              format === "png"
                ? { format, longSide: long }
                : { format, quality: 80, longSide: long }
            );
          } catch {
            return null;
          }
        };
        const png = await take("png");
        let fit = png
          ? fitShot(png.data, { turn, max: CHAT_SHOT_MAX, longSide: long })
          : null;
        // Not a PNG this can read: the helper's JPEG, only when unturned
        if (!fit && turn === 0) {
          const jpeg = await take("jpeg");
          if (jpeg) fit = fitShot(jpeg.data, { turn, max: CHAT_SHOT_MAX });
        }
        if (fit) shot = shotOf(fit, long);
      } else {
        // No live picture: simctl's full-size still, made the point size
        // the last helper gave (so its scale is the device's own)
        const data = await (this.deps.shot ?? this.deps.screenshot)(this.udid);
        const pts = this.knownPts;
        const long = pts ? shotLongSide(pts) : undefined;
        const fit = data
          ? fitShot(data, {
              // simctl already stands a turned screen upright (measured on
              // an iPhone Duo, Xcode 27.2)
              turn: 0,
              max: CHAT_SHOT_FULL_MAX,
              ...(long ? { longSide: long } : {}),
            })
          : null;
        if (fit && long) shot = shotOf(fit, long);
        else if (fit && data)
          shot = {
            ok: true,
            ...fit,
            unit: "pixels",
            // Never seen live here: the usual scale for the kind of device,
            // and less when the picture was made smaller to fit
            scale: guessScale(this.device.name, data, fit),
          };
      }
      if (offGen !== this.chatsOffGen) return this.refuse("chats_off");
      if (!shot)
        return this.refuse("shot_failed", { device: this.device.name });
      // The owner touched or typed while it was taken: it is dropped
      const again = chatLook(this.drive, this.deps.now(), typing());
      if ("refuse" in again)
        return this.refuse(again.refuse, { retryS: again.retryS });
      this.chatHold?.counter.add("screenshot");
      return shot;
    } finally {
      this.chatBusy = false;
    }
  }

  // ---------- the driving lock ----------

  private driveEvent(e: Parameters<typeof driveStep>[1]): void {
    this.applyDrive(driveStep(this.drive, e), this.deps.now());
  }

  private applyDrive(d: ReturnType<typeof driveStep>, _now: number): void {
    const was = this.drive.driver;
    this.drive = d.state;
    // Driving moved away from a viewer: the keys it held come up
    if (
      was.kind === "owner" &&
      (d.state.driver.kind !== "owner" ||
        d.state.driver.viewerId !== was.viewerId)
    ) {
      const v = this.viewers.get(was.viewerId);
      if (v) this.releaseKeys(v);
    }
    // A chat lost the screen: its call in flight answers "taken over"
    if (
      was.kind === "chat" &&
      (d.state.driver.kind !== "chat" ||
        d.state.driver.sessionId !== was.sessionId)
    )
      this.chatGen++;
    if (d.cancelInput) this.helper?.cancelInput().catch(() => {});
    if (d.changed) this.broadcastState();
  }

  private releaseKeys(v: Viewer): void {
    if (v.heldKeys.size === 0) return;
    const keys = [...v.heldKeys];
    v.heldKeys.clear();
    for (const k of keys) this.helper?.key(k, "up", 0).catch(() => {});
  }

  // ---------- ticks ----------

  private startTicks(): void {
    if (this.timers.tick) return;
    this.timers.tick = setInterval(() => this.tick(), this.t.tickMs);
    this.timers.usage = setInterval(() => {
      const now = this.deps.now();
      for (const v of this.viewers.values()) v.counter.flush(now);
      this.chatHold?.counter.flush(now);
    }, this.t.usageFlushMs);
  }

  private stopTicks(): void {
    this.clear("tick");
    this.clear("usage");
  }

  private tick(): void {
    const now = this.deps.now();
    const h = this.chatHold;
    if (h) {
      h.budget.note(now, true, this.visibleCount() > 0, this.holdMs());
      // A long call (an install) keeps its hold until it answers
      if (this.chatBusy) h.until = Math.max(h.until, now + this.holdMs());
      else if (now >= h.until) this.endHold(now);
      else if ("code" in h.budget.check(now))
        this.endHold(now, true, "unwatched");
    }
    const deadline = nextDeadline(this.drive);
    if (deadline !== null && now >= deadline)
      this.driveEvent({ t: "tick", at: now });
    void this.checkScreen(now);
    for (const v of [...this.viewers.values()]) {
      if (stalled(v.pace.v, now) || stalled(v.pace.j, now)) {
        this.send(
          v,
          JSON.stringify({
            t: "error",
            code: "stalled",
            text: SIM_TEXT.stalled,
          } satisfies ServerMsg)
        );
        // In the machine's log: this is otherwise invisible on both sides
        console.warn(
          `[sim] dropped a viewer that confirmed no picture for 10 s (unconfirmed: ${v.pace.v.unacked.size} video, ${v.pace.j.unacked.size} still)`
        );
        this.dropViewer(v, SIM_CLOSE.stalled, true);
        continue;
      }
      if (
        this.mode === "live" &&
        v.id !== this.pacerId &&
        fellBehind(v.pace, now)
      ) {
        v.pace.catchUp = true;
        this.caughtUp(v, now);
      }
      this.maybeQuality(v, now);
    }
    const pacer = this.pacerId ? this.viewers.get(this.pacerId) : undefined;
    if (pacer && this.ctl && this.mode === "live") {
      if (this.ctl.check(now, pacer.meter, oldestAge(pacer.pace.v, now)))
        this.reconfigure();
    }
  }

  // ---------- what viewers are told ----------

  private setNotice(n: SimNotice | null): void {
    this.notice = n;
    this.broadcastState();
  }

  private flashNotice(n: SimNotice): void {
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    const before = this.notice;
    this.setNotice(n);
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null;
      if (this.notice === n)
        this.setNotice(before && before.code !== n.code ? before : null);
    }, this.t.noticeMs);
  }

  inputView(): InputView {
    const h = this.hello;
    const on = this.mode === "live" && !!h && !this.inputOff;
    const buttons: SimButton[] = [];
    if (on && h) {
      for (const b of h.input.buttons)
        if (
          isSimButton(b) &&
          !buttons.includes(b) &&
          !(isPoseButton(b) && !mayFold(this.screenCount))
        )
          buttons.push(b);
      // Rotate is worked out here from the lit screen, so it needs all
      // three, or else devicectl to turn it
      if (this.helperTurns() || this.devicectlTurns())
        buttons.push("rotate-left", "rotate-right");
    }
    return {
      touch: on && !!h?.input.touch,
      keys: on && !!h?.input.keys,
      text: on && !!h?.input.text,
      buttons,
    };
  }

  /** The helper has all three ways to hold the device (a Device Hub simulator) */
  private helperTurns(): boolean {
    const h = this.hello;
    return !!h && HELD_BUTTONS.every((b) => h.input.buttons.includes(b));
  }

  /**
   * Rotate can go through devicectl instead: it is wired in and has
   * answered for this device's screens (so this Mac's Xcode has it)
   */
  private devicectlTurns(): boolean {
    return (
      !!this.deps.orient &&
      !!this.developerDir &&
      this.screenCount !== null &&
      !this.devicectlTurnFailed
    );
  }

  /**
   * A quarter turn left or right, worked out from the lit screen now: the
   * helper's turn button where it has them, else one devicectl call with a
   * fixed way to hold it (no retry). Rejects with code rotate_failed when
   * devicectl failed
   */
  private async turn(direction: "left" | "right"): Promise<void> {
    if (direction !== "left" && direction !== "right")
      throw Object.assign(new Error("bad direction"), { code: "bad_request" });
    const held = heldAfter(this.screen, direction);
    if (this.helperTurns()) {
      if (!this.helper)
        throw Object.assign(new Error("no helper"), { code: "input_failed" });
      return this.helper.button(held, "press");
    }
    const ok =
      this.deps.orient && this.developerDir && this.devicectlTurns()
        ? await this.deps
            .orient(this.udid, held, this.developerDir)
            .catch(() => false)
        : false;
    if (!ok) {
      // Not tried again: the rotate buttons go until this session ends
      this.devicectlTurnFailed = true;
      this.broadcastState();
      throw Object.assign(new Error("devicectl didn't turn it"), {
        code: "rotate_failed",
      });
    }
  }

  /** The buttons this device has, for checking a viewer's message */
  buttons(): string[] {
    return this.inputView().buttons;
  }

  private qualityOf(v: Viewer, now: number): QualityView | null {
    if (this.mode === "starting") return null;
    if (this.mode === "stills")
      return {
        step: 0,
        label: "Stills",
        fps: v.meter.fps(now),
        latencyMs: v.meter.latencyMs(),
        mode: "stills",
        pref: v.pref,
        slow: v.meter.slowNow(),
      };
    if (v.pace.mode === "jpeg") {
      const c = v.jctl;
      return {
        step: c?.step ?? 1,
        label: v.forcedJpeg ? "Data saver" : (c?.label() ?? "Data saver"),
        fps: v.meter.fps(now),
        latencyMs: v.meter.latencyMs(),
        mode: "jpeg",
        pref: v.pref,
        slow: v.meter.slowNow(),
        lowered: !v.forcedJpeg && !!c?.lowered(),
      };
    }
    const c = this.ctl;
    const step = c?.step ?? 4;
    return {
      step,
      label: h264Step(step).label,
      fps: v.meter.fps(now),
      latencyMs: v.meter.latencyMs(),
      mode: "h264",
      pref: v.pref,
      slow: v.meter.slowNow(),
      lowered: !!c && c.lowered(),
    };
  }

  private stateFor(v: Viewer, now: number): SimStateMsg {
    const live =
      !this.ended &&
      ((this.mode === "live" && !!this.helper) ||
        (this.mode === "stills" && this.timers.stills !== null));
    return {
      t: "state",
      v: SIM_V,
      device: {
        udid: this.udid,
        name: this.device.name,
        runtime: this.device.runtime,
      },
      machine: this.deps.macName(),
      mode: this.mode,
      live: live && v.pace.visible,
      driver: driverView(this.drive, v.id),
      viewers: this.viewers.size,
      quality: this.qualityOf(v, now),
      input: this.inputView(),
      notice: this.notice,
      ...(this.screen ? { turn: this.screen.turn } : {}),
    };
  }

  /** A viewer's state, when anything but the numbers changed (or force) */
  private sendState(v: Viewer, force = false): void {
    const now = this.deps.now();
    const s = this.stateFor(v, now);
    const key = JSON.stringify({
      ...s,
      quality: s.quality ? { ...s.quality, fps: 0, latencyMs: 0 } : null,
    });
    if (!force && key === v.lastState) return;
    v.lastState = key;
    v.lastQualityAt = now;
    this.send(v, JSON.stringify(s));
  }

  /** The numbers on the quality line: at most once a second */
  private maybeQuality(v: Viewer, now: number): void {
    if (now - v.lastQualityAt < 1000) {
      this.sendState(v, false);
      return;
    }
    this.sendState(v, true);
  }

  broadcastState(): void {
    for (const v of this.viewers.values()) this.sendState(v);
  }

  /** A chat's tap or swipe, to every watching page: they ring the spot */
  private markViewers(m: SimMarkMsg): void {
    const text = JSON.stringify(m);
    for (const v of this.viewers.values()) this.send(v, text);
  }

  /** Words for "stopped": the stopping viewer's place, as each viewer reads it */
  static stoppedText(device: string, by: SimClient): string {
    return `${device} was stopped ${clientPlace(by)}.`;
  }
}

/** A chat's screenshot from a fitted still: points, or pixels with the scale */
function shotOf(
  fit: FittedShot,
  long: number
): Extract<ChatShot, { ok: true }> {
  const side = Math.max(fit.width, fit.height);
  return {
    ok: true,
    ...fit,
    unit: side === long ? "points" : "pixels",
    scale:
      side === long
        ? 1
        : // Pixels a point: a tap's point is the pixel over this
          Math.min(4, Math.max(0.01, Math.round((side / long) * 1000) / 1000)),
  };
}

/**
 * Pixels a point for a device never seen live here: 2 for an iPad or an
 * iPhone SE, 3 for other iPhones, times how much smaller the still was made
 */
function guessScale(
  name: string,
  original: Uint8Array,
  fit: FittedShot
): number {
  const base = /\b(iPad|SE)\b/i.test(name) ? 2 : 3;
  const size =
    imageKind(original) === "png" ? pngSize(original) : jpegSize(original);
  if (!size) return base;
  const k = Math.max(fit.width, fit.height) / Math.max(size.width, size.height);
  return Math.round(base * k * 1000) / 1000;
}

/** A PNG's size from its header; null when it isn't one */
export function pngSize(
  b: Uint8Array
): { width: number; height: number } | null {
  if (b.length < 24 || imageKind(b) !== "png") return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const width = v.getUint32(16);
  const height = v.getUint32(20);
  return width > 0 && height > 0 && width <= 16384 && height <= 16384
    ? { width, height }
    : null;
}
