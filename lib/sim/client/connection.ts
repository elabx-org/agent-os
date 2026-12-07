/**
 * One viewer's socket to a simulator (/ws/sim): hello, the machine's state,
 * the pictures, and everything the page sends back. Reconnects by itself
 * with a fresh key frame (0.5, 1, 2, 4, 8, then every 10 s), says
 * "Reconnecting" after a second and "Lost" after 15, and gives up after two
 * minutes until Try again. It doesn't reconnect after the machine said no
 * for good (4403, 4404, 4409, 4410). A hidden page stops asking for
 * pictures at once and closes after a minute. Plain DOM, no React: the
 * panel reads it through subscribe and getSnapshot.
 */
import {
  SIM_CLOSE_FINAL,
  SIM_CLOSE_NORMAL,
  parseServerMsg,
  type EndedReason,
  type ErrorCode,
  type SimMarkMsg,
  type SimStateMsg,
  type ViewerHello,
  type ViewerMsg,
} from "../protocol";
import { splitText } from "./keys";

export type ConnStatus =
  /** The first connect, nothing shown yet */
  | "connecting"
  | "open"
  /** Dropped; trying again */
  | "reconnecting"
  /** 15 s without the machine: still trying until 2 minutes, then waits */
  | "lost"
  /** Hidden for a minute: closed on purpose, back when shown */
  | "paused"
  /** The machine said no for good, or it ended */
  | "final";

export interface ConnSnapshot {
  status: ConnStatus;
  /** Dropped for over a second: the picture greys with "Reconnecting" */
  showReconnecting: boolean;
  /** Still trying (false once two minutes have passed) */
  retrying: boolean;
  state: SimStateMsg | null;
  ended: { reason: EndedReason; text: string } | null;
  error: { code: ErrorCode; text: string } | null;
  closeCode: number | null;
}

/** Delays between tries, ms; the last repeats */
export const BACKOFF_MS = [500, 1000, 2000, 4000, 8000, 10000];
export const SHOW_RECONNECTING_MS = 1000;
export const LOST_AFTER_MS = 15_000;
export const GIVE_UP_MS = 120_000;
export const PING_MS = 20_000;
export const PONG_WAIT_MS = 10_000;
export const HIDDEN_CLOSE_MS = 60_000;
/** Typed text is gathered this long, then sent in pieces */
export const TYPE_MS = 50;

/** The little of a WebSocket this uses (a fake in the tests) */
export interface SocketLike {
  binaryType: string;
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string | Uint8Array): void;
  close(code?: number): void;
}

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(t: unknown): void;
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

export interface SimConnectionOptions {
  /** ws: or wss: URL */
  url: string;
  /** The hello for each connect (the same viewer id every time) */
  hello: () => ViewerHello;
  open?: (url: string) => SocketLike;
  clock?: Clock;
}

const OPEN = 1;

export class SimConnection {
  private ws: SocketLike | null = null;
  private snap: ConnSnapshot = {
    status: "connecting",
    showReconnecting: false,
    retrying: true,
    state: null,
    ended: null,
    error: null,
    closeCode: null,
  };
  private listeners = new Set<() => void>();
  private markers = new Set<(m: SimMarkMsg) => void>();
  private pictures: ((bytes: Uint8Array) => void) | null = null;
  private attempts = 0;
  private droppedAt: number | null = null;
  /** Paused by the viewer (hold), not by a hidden page */
  private held = false;
  private timers = new Map<string, unknown>();
  private visible = true;
  private focused = true;
  private stopped = false;
  private typed = "";
  private readonly clock: Clock;
  private readonly openSocket: (url: string) => SocketLike;

  constructor(private readonly opts: SimConnectionOptions) {
    this.clock = opts.clock ?? realClock;
    this.openSocket =
      opts.open ?? ((url) => new WebSocket(url) as unknown as SocketLike);
  }

  // ---- reading ----

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): ConnSnapshot => this.snap;

  /** A chat's tap or swipe as it happens (the picture rings it) */
  onMark = (fn: (m: SimMarkMsg) => void): (() => void) => {
    this.markers.add(fn);
    return () => this.markers.delete(fn);
  };

  /** Where pictures go (the decoder); null drops them unacked */
  setPictureSink(fn: ((bytes: Uint8Array) => void) | null) {
    this.pictures = fn;
  }

  private set(patch: Partial<ConnSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    for (const fn of this.listeners) fn();
  }

  // ---- the socket ----

  start() {
    if (this.stopped || this.ws) return;
    this.connect();
  }

  private connect() {
    this.clear("retry");
    let ws: SocketLike;
    try {
      ws = this.openSocket(this.opts.url);
    } catch {
      this.dropped(0);
      return;
    }
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      if (this.ws !== ws) return;
      try {
        ws.send(
          JSON.stringify({ ...this.opts.hello(), visible: this.visible })
        );
      } catch {
        return;
      }
      // Open only counts once the machine answers: a socket that opens and
      // drops at once keeps backing off and still says Reconnecting
      this.ping();
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      const data = ev.data;
      if (typeof data === "string") this.onText(data);
      else if (data instanceof ArrayBuffer)
        this.pictures?.(new Uint8Array(data));
      else if (ArrayBuffer.isView(data))
        this.pictures?.(
          new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        );
    };
    ws.onerror = () => {};
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clear("ping", "pong");
      this.dropped(ev.code);
    };
  }

  private onText(text: string) {
    const msg = parseServerMsg(text);
    if (!msg) return;
    switch (msg.t) {
      case "state":
        if (this.snap.status !== "open") {
          this.attempts = 0;
          this.droppedAt = null;
          this.clear("show", "lost", "giveup");
          this.set({
            status: "open",
            showReconnecting: false,
            retrying: true,
            ended: null,
            error: null,
            closeCode: null,
          });
        }
        this.set({ state: msg });
        break;
      case "mark":
        for (const fn of this.markers) fn(msg);
        break;
      case "pong":
        this.clear("pong");
        break;
      case "ended":
        this.set({ ended: { reason: msg.reason, text: msg.text } });
        break;
      case "error":
        this.set({ error: { code: msg.code, text: msg.text } });
        break;
    }
  }

  private dropped(code: number) {
    if (this.stopped) return;
    if (SIM_CLOSE_FINAL.includes(code)) {
      this.clear("show", "lost", "giveup", "retry", "hidden");
      this.set({
        status: "final",
        showReconnecting: false,
        retrying: false,
        closeCode: code,
      });
      return;
    }
    if (this.snap.status === "paused") return;
    const now = this.clock.now();
    if (this.droppedAt === null) {
      this.droppedAt = now;
      this.later("show", SHOW_RECONNECTING_MS, () =>
        this.set({ showReconnecting: true })
      );
      this.later("lost", LOST_AFTER_MS, () => this.set({ status: "lost" }));
      this.later("giveup", GIVE_UP_MS, () => {
        this.clear("retry");
        this.ws?.close(SIM_CLOSE_NORMAL);
        this.ws = null;
        this.set({ status: "lost", retrying: false });
      });
    }
    this.set({
      status: this.snap.status === "lost" ? "lost" : "reconnecting",
      closeCode: code,
    });
    if (!this.snap.retrying) return;
    const delay = BACKOFF_MS[Math.min(this.attempts, BACKOFF_MS.length - 1)];
    this.attempts++;
    this.later("retry", delay, () => this.connect());
  }

  private ping() {
    this.later("ping", PING_MS, () => {
      const ws = this.ws;
      if (!ws || ws.readyState !== OPEN) return;
      this.later("pong", PONG_WAIT_MS, () => this.reconnectNow());
      this.send({ t: "ping", at: this.clock.now() });
      this.ping();
    });
  }

  /** Close and connect again at once (a silent socket, or a fresh start) */
  private reconnectNow() {
    const ws = this.ws;
    this.ws = null;
    this.clear("ping", "pong");
    try {
      ws?.close(SIM_CLOSE_NORMAL);
    } catch {}
    this.dropped(0);
  }

  // ---- sending ----

  get isOpen(): boolean {
    return !!this.ws && this.ws.readyState === OPEN;
  }

  send(msg: ViewerMsg): boolean {
    // Typed text still waiting goes first, so nothing overtakes it
    if (msg.t === "key" || msg.t === "button") this.flushTyped();
    if (!this.isOpen) return false;
    try {
      this.ws!.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  /** A 16-byte touch (lib/sim/protocol.ts encodeViewerTouch) */
  sendBinary(bytes: Uint8Array): boolean {
    this.flushTyped();
    if (!this.isOpen) return false;
    try {
      this.ws!.send(bytes);
      return true;
    } catch {
      return false;
    }
  }

  /** The page was shown or hidden, focused or not */
  setVisible(visible: boolean, focused: boolean) {
    const changed = visible !== this.visible || focused !== this.focused;
    this.visible = visible;
    this.focused = focused;
    if (visible) {
      this.clear("hidden");
      if (this.snap.status === "paused") {
        if (this.held) return;
        this.set({ status: "reconnecting", showReconnecting: false });
        this.connect();
        return;
      }
    } else if (!this.timers.has("hidden") && this.snap.status !== "final") {
      this.later("hidden", HIDDEN_CLOSE_MS, () => this.pause());
    }
    if (changed) this.send({ t: "visible", visible, focused });
  }

  /** The viewer paused it: closed until release(), whatever the page does */
  hold() {
    this.held = true;
    this.pause();
  }

  /** The viewer's pause ends */
  release() {
    if (this.held) this.retry();
  }

  /** Closed on purpose (hidden a minute, or the page going away) */
  pause() {
    this.clear("hidden", "retry", "ping", "pong", "show", "lost", "giveup");
    const ws = this.ws;
    this.ws = null;
    this.droppedAt = null;
    this.attempts = 0;
    this.set({ status: "paused", showReconnecting: false, retrying: true });
    try {
      ws?.close(SIM_CLOSE_NORMAL);
    } catch {}
  }

  /** Try again: from the start, whatever happened */
  retry() {
    this.clear("hidden", "retry", "ping", "pong", "show", "lost", "giveup");
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close(SIM_CLOSE_NORMAL);
    } catch {}
    this.attempts = 0;
    this.droppedAt = null;
    this.stopped = false;
    this.held = false;
    this.set({
      status: "connecting",
      showReconnecting: false,
      retrying: true,
      ended: null,
      error: null,
      closeCode: null,
    });
    this.connect();
  }

  /**
   * Typed text (already checked by splitText): gathered for 50 ms, then sent
   * in pieces of at most 100. A key, button or touch sent meanwhile flushes
   * it first.
   */
  type(text: string) {
    if (!text) return;
    this.typed += text;
    if (!this.timers.has("type"))
      this.later("type", TYPE_MS, () => this.flushTyped());
  }

  private flushTyped() {
    this.clear("type");
    if (!this.typed) return;
    const { pieces } = splitText(this.typed);
    this.typed = "";
    for (const text of pieces) this.send({ t: "text", text });
  }

  /** Gone for good: no timers, no socket */
  close() {
    this.stopped = true;
    this.typed = "";
    for (const t of this.timers.values()) this.clock.clearTimeout(t);
    this.timers.clear();
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close(SIM_CLOSE_NORMAL);
    } catch {}
    this.listeners.clear();
    this.markers.clear();
    this.pictures = null;
  }

  /** Timers left (the tests check none are) */
  get pendingTimers(): number {
    return this.timers.size;
  }

  private later(name: string, ms: number, fn: () => void) {
    this.clear(name);
    this.timers.set(
      name,
      this.clock.setTimeout(() => {
        this.timers.delete(name);
        fn();
      }, ms)
    );
  }

  private clear(...names: string[]) {
    for (const n of names) {
      const t = this.timers.get(n);
      if (t !== undefined) {
        this.clock.clearTimeout(t);
        this.timers.delete(n);
      }
    }
  }
}

/** The socket's URL: an explicit /m/<id>/ path for a linked Mac, so the
 *  tab's machine marker never sends it elsewhere; the server itself with
 *  machine=hub, for the same reason */
export function simSocketUrl(
  loc: { protocol: string; host: string },
  target: { id: string; kind: "machine" | "here" },
  udid: string
): string {
  const scheme = loc.protocol === "https:" ? "wss:" : "ws:";
  const q = `device=${encodeURIComponent(udid)}`;
  return target.kind === "here"
    ? `${scheme}//${loc.host}/ws/sim?${q}&machine=hub`
    : `${scheme}//${loc.host}/m/${encodeURIComponent(target.id)}/ws/sim?${q}`;
}
