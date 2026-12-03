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
  pickDisplay,
  type SimDisplay,
} from "./displays";
import {
  driverView,
  initialDrive,
  nextDeadline,
  step as driveStep,
  type DriveState,
  type OwnerInput,
} from "./drive";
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
  type SimStateMsg,
  type ViewerHello,
  type ViewerMsg,
  type ViewerTouch,
  viewerVideo,
  viewerVideoConfig,
} from "./protocol";
import { RttMeter, StepController, h264Step, jpegStep } from "./quality";
import { classifyExit, restartDelay } from "./restart";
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
  /** The screen the helper was started on, when devicectl said */
  private screen: SimDisplay | null = null;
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
          this.helper?.button(
            msg.name === "rotate-left"
              ? heldAfter(this.screen, "left")
              : msg.name === "rotate-right"
                ? heldAfter(this.screen, "right")
                : msg.name
          )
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
      if (all) this.ended = true;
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
    if (this.visibleCount() === 0) return;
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
    if (this.ended || this.visibleCount() === 0) {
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
      if (this.ended || this.visibleCount() === 0) {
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
    if (kind === "normal" && this.visibleCount() === 0) return;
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
    if (this.visibleCount() > 0) this.scheduleRestart(delay);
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
      return pickDisplay(list);
    } finally {
      this.displaysBusy = false;
      this.displaysAt = this.deps.now();
    }
  }

  /**
   * While watched and live, every few seconds: the lit screen moved (the
   * iPhone Duo folded or unfolded) restarts the helper on it; a new turn of
   * the same screen only goes to the viewers
   */
  private async checkScreen(now: number): Promise<void> {
    if (!this.deps.displays || this.displaysBusy || this.starting) return;
    if (!this.helper || this.mode !== "live" || this.visibleCount() === 0)
      return;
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
    if (this.viewers.size === 0) return this.maybeIdle();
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
    if (this.helper && !this.timers.helperStop) {
      this.timers.helperStop = setTimeout(() => {
        this.timers.helperStop = null;
        if (this.visibleCount() === 0) {
          void this.stopHelper().then(() => {
            if (this.viewers.size === 0) this.maybeIdle();
          });
        }
      }, this.t.helperStopMs);
    }
  }

  private noViewers(): void {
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
    }, this.t.usageFlushMs);
  }

  private stopTicks(): void {
    this.clear("tick");
    this.clear("usage");
  }

  private tick(): void {
    const now = this.deps.now();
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
        if (isSimButton(b) && !buttons.includes(b)) buttons.push(b);
      // Rotate is worked out here from the lit screen, so it needs all three
      if (HELD_BUTTONS.every((b) => h.input.buttons.includes(b)))
        buttons.push("rotate-left", "rotate-right");
    }
    return {
      touch: on && !!h?.input.touch,
      keys: on && !!h?.input.keys,
      text: on && !!h?.input.text,
      buttons,
    };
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

  /** Words for "stopped": the stopping viewer's place, as each viewer reads it */
  static stoppedText(device: string, by: SimClient): string {
    return `${device} was stopped ${clientPlace(by)}.`;
  }
}
