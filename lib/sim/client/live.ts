/**
 * The live picture of one simulator on this page: its socket and its
 * decoder, shared by every panel that shows it (the dock and the open Duo's
 * page never open a second one). The last panel to let go closes both, so
 * nothing is left asking for pictures. Browser only.
 */
import type { SimClient, SimPref } from "../protocol";
import { SimConnection, simSocketUrl, type ConnSnapshot } from "./connection";
import { SimPicture, type PictureSize } from "./decoder";
import { chooseDecodePath, type DecodePath } from "./frames";
import { netKind } from "./view";

export interface LiveSnapshot {
  conn: ConnSnapshot;
  size: PictureSize | null;
  /** A picture is on the canvas */
  drawn: boolean;
  /** Pictures come as JPEG on this connection */
  jpeg: boolean;
}

export interface LiveContext {
  client: SimClient;
  pref: () => SimPref;
  jpegOnly: () => boolean;
  /** The decoder failed three times: the page goes to JPEG */
  onBroken: () => void;
}

/** A viewer id: 24 random letters and digits (the machine takes 16 to 32) */
export function makeViewerId(): string {
  const bytes = new Uint8Array(24);
  try {
    crypto.getRandomValues(bytes);
  } catch {
    for (let i = 0; i < bytes.length; i++)
      bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(
    bytes,
    (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]
  ).join("");
}

/** One id per page load, the same on every reconnect */
const VIEWER_ID = makeViewerId();

export class LivePicture {
  readonly conn: SimConnection;
  readonly picture: SimPicture;
  private path: DecodePath = { codecs: ["jpeg"], h264Max: 0 };
  private snap: LiveSnapshot;
  private listeners = new Set<() => void>();
  private lastStatus: ConnSnapshot["status"] = "connecting";
  refs = 0;
  closeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly key: string,
    target: { id: string; kind: "machine" | "here" },
    udid: string,
    private readonly ctx: LiveContext
  ) {
    this.conn = new SimConnection({
      url: simSocketUrl(window.location, target, udid),
      hello: () => ({
        t: "hello",
        v: 1,
        viewer: VIEWER_ID,
        codecs: this.path.codecs,
        h264Max: this.path.h264Max,
        screen: {
          w: clampInt(window.screen?.width || window.innerWidth, 1, 10000),
          h: clampInt(window.screen?.height || window.innerHeight, 1, 10000),
          dpr: Math.min(5, Math.max(0.5, window.devicePixelRatio || 1)),
        },
        client: ctx.client,
        pref: ctx.pref(),
        net: netKind(
          (
            navigator as Navigator & {
              connection?: { type?: string; effectiveType?: string };
            }
          ).connection
        ),
        visible: document.visibilityState === "visible",
      }),
    });
    this.picture = new SimPicture({
      ack: (s, seq, decodeMs) =>
        this.conn.send({
          t: "ack",
          s,
          seq,
          decodeMs: Math.round(decodeMs * 10) / 10,
        }),
      sync: () => this.conn.send({ t: "sync" }),
      onSize: (size) => this.patch({ size }),
      onDrawn: () => this.patch({ drawn: true }),
      onBroken: () => ctx.onBroken(),
    });
    this.snap = {
      conn: this.conn.getSnapshot(),
      size: null,
      drawn: false,
      jpeg: true,
    };
    this.conn.setPictureSink((bytes) => this.picture.handle(bytes));
    this.conn.subscribe(() => {
      const c = this.conn.getSnapshot();
      // A fresh socket: the old pictures are gone, a key frame comes
      if (c.status === "open" && this.lastStatus !== "open")
        this.picture.reset();
      this.lastStatus = c.status;
      this.patch({ conn: c });
    });
    void this.begin();
  }

  private async begin() {
    this.path = await chooseDecodePath({
      secure: window.isSecureContext,
      decoder: typeof VideoDecoder === "function" ? VideoDecoder : undefined,
      jpegOnly: this.ctx.jpegOnly(),
    });
    this.patch({ jpeg: !this.path.codecs.includes("h264") });
    this.conn.start();
  }

  /** The decoder failed: connect again asking for JPEG only */
  toJpeg() {
    this.path = { codecs: ["jpeg"], h264Max: 0 };
    this.patch({ jpeg: true });
    this.picture.reset();
    this.conn.retry();
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = () => this.snap;

  private patch(p: Partial<LiveSnapshot>) {
    this.snap = { ...this.snap, ...p };
    for (const fn of this.listeners) fn();
  }

  close() {
    this.conn.close();
    this.picture.close();
    this.listeners.clear();
  }
}

const clampInt = (n: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, Math.round(Number.isFinite(n) ? n : lo)));

const live = new Map<string, LivePicture>();

/** The live picture for (target, udid), made on first use */
export function holdLive(
  target: { id: string; kind: "machine" | "here" },
  udid: string,
  ctx: LiveContext
): LivePicture {
  const key = `${target.id}:${udid}`;
  let l = live.get(key);
  if (!l) {
    l = new LivePicture(key, target, udid, ctx);
    live.set(key, l);
  }
  if (l.closeTimer) clearTimeout(l.closeTimer);
  l.closeTimer = null;
  l.refs++;
  return l;
}

/** Let go; the last one closes it (after a moment, so a remount reuses it) */
export function releaseLive(l: LivePicture) {
  l.refs = Math.max(0, l.refs - 1);
  if (l.refs > 0 || l.closeTimer) return;
  l.closeTimer = setTimeout(() => {
    l.closeTimer = null;
    if (l.refs > 0) return;
    live.delete(l.key);
    l.close();
  }, 250);
}

/** Every live picture on the page (the decoder failing moves them all) */
export function everyLive(): LivePicture[] {
  return [...live.values()];
}

/** The page is going away: close every socket now */
export function closeAllLive() {
  for (const l of live.values()) {
    if (l.closeTimer) clearTimeout(l.closeTimer);
    l.close();
  }
  live.clear();
}
