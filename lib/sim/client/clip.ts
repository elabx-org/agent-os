/**
 * Record a clip of the simulator on the owner's page: the picture the page
 * already shows is copied, turned upright, onto a canvas of its own and
 * recorded there with the browser's MediaRecorder; nothing new is asked of
 * the Mac. It stops by itself at a minute, or before the clip outgrows
 * what the server keeps. The rules are pure; ClipRecorder is browser only.
 */
import { CLIP_BYTES_MAX, CLIP_MS_MAX } from "../clip-limits";

/** The recorder's bitrate: a minute stays well under the size limit */
export const CLIP_BITS_PER_S = 2_000_000;
/** The recorder hands over a piece this often, ms */
export const CLIP_SLICE_MS = 1000;
/** Frames a second drawn onto the recording */
export const CLIP_FPS = 30;

/** In order: MP4 first (it plays everywhere, the iPhone too), then WebM */
export const CLIP_TYPES_WANTED = [
  "video/mp4;codecs=avc1",
  "video/mp4",
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
] as const;

/** The first type this browser records; null: it can't record */
export function chooseClipType(
  supported: ((type: string) => boolean) | null
): string | null {
  if (!supported) return null;
  for (const t of CLIP_TYPES_WANTED) {
    try {
      if (supported(t)) return t;
    } catch {
      // the next
    }
  }
  return null;
}

/** "0:07", "1:00" */
export function clipTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Whether to stop now: a minute is up, or the next piece might not fit */
export function clipShouldStop(ms: number, bytes: number): boolean {
  return (
    ms >= CLIP_MS_MAX ||
    bytes + (CLIP_BITS_PER_S / 8) * (CLIP_SLICE_MS / 1000) * 2 > CLIP_BYTES_MAX
  );
}

/** The recording's size for a picture w×h turned `turn` quarter turns, even sides, long side at most 1280 */
export function clipSize(
  w: number,
  h: number,
  turn: number
): { w: number; h: number } {
  const [W, H] = turn % 2 === 1 ? [h, w] : [w, h];
  const k = Math.min(1, 1280 / Math.max(W, H, 1));
  const even = (n: number) => Math.max(2, Math.round((n * k) / 2) * 2);
  return { w: even(W), h: even(H) };
}

export type ClipDone =
  | { ok: true; blob: Blob; ms: number }
  | { ok: false; why: "empty" | "failed" };

/**
 * One recording: start() copies `source` (the picture's canvas, read each
 * frame since the page may swap it) turned by `turn()`, until stop(), a
 * minute or the size limit. done gets the clip once
 */
export class ClipRecorder {
  private rec: MediaRecorder | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private raf = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private parts: Blob[] = [];
  private bytes = 0;
  private startedAt = 0;
  private stoppedAt = 0;
  private finished = false;

  constructor(
    private readonly source: () => HTMLCanvasElement | null,
    private readonly turn: () => number,
    private readonly done: (r: ClipDone) => void,
    private readonly now: () => number = () => performance.now()
  ) {}

  static type(): string | null {
    if (typeof MediaRecorder === "undefined") return null;
    if (typeof HTMLCanvasElement === "undefined") return null;
    if (!("captureStream" in HTMLCanvasElement.prototype)) return null;
    return chooseClipType((t) => MediaRecorder.isTypeSupported(t));
  }

  get elapsed(): number {
    return this.startedAt ? (this.stoppedAt || this.now()) - this.startedAt : 0;
  }

  /** false when it couldn't start */
  start(): boolean {
    const type = ClipRecorder.type();
    const src = this.source();
    if (!type || !src || src.width < 2 || src.height < 2) return false;
    const size = clipSize(src.width, src.height, this.turn());
    const canvas = document.createElement("canvas");
    canvas.width = size.w;
    canvas.height = size.h;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return false;
    this.canvas = canvas;
    const draw = () => {
      this.raf = requestAnimationFrame(draw);
      const s = this.source();
      if (!s || s.width < 2 || s.height < 2) return;
      const t = ((this.turn() % 4) + 4) % 4;
      const [W, H] = t % 2 === 1 ? [s.height, s.width] : [s.width, s.height];
      const k = Math.min(canvas.width / W, canvas.height / H);
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((t * Math.PI) / 2);
      ctx.scale(k, k);
      ctx.drawImage(s, -s.width / 2, -s.height / 2);
      ctx.restore();
    };
    draw();
    let rec: MediaRecorder;
    try {
      const stream = canvas.captureStream(CLIP_FPS);
      rec = new MediaRecorder(stream, {
        mimeType: type,
        videoBitsPerSecond: CLIP_BITS_PER_S,
      });
    } catch {
      this.cleanup();
      return false;
    }
    this.rec = rec;
    rec.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0) return;
      // Never past the limit: a piece that wouldn't fit ends it
      if (this.bytes + e.data.size > CLIP_BYTES_MAX) {
        this.stop();
        return;
      }
      this.parts.push(e.data);
      this.bytes += e.data.size;
      if (clipShouldStop(this.elapsed, this.bytes)) this.stop();
    };
    rec.onerror = () => this.finish(false);
    rec.onstop = () => this.finish(true);
    try {
      rec.start(CLIP_SLICE_MS);
    } catch {
      this.cleanup();
      return false;
    }
    this.startedAt = this.now();
    this.timer = setInterval(() => {
      if (clipShouldStop(this.elapsed, this.bytes)) this.stop();
    }, 250);
    return true;
  }

  stop() {
    if (!this.rec || this.rec.state === "inactive") return;
    this.stoppedAt = this.now();
    try {
      this.rec.stop();
    } catch {
      this.finish(false);
    }
  }

  /** Let go without a clip (the panel went away) */
  cancel() {
    this.finished = true;
    this.stop();
    this.cleanup();
  }

  private finish(ok: boolean) {
    if (this.finished) return;
    this.finished = true;
    const ms = Math.min(CLIP_MS_MAX, Math.round(this.elapsed));
    const type = this.rec?.mimeType || this.parts[0]?.type || "video/webm";
    this.cleanup();
    if (!ok) return this.done({ ok: false, why: "failed" });
    if (this.bytes === 0 || ms < 1)
      return this.done({ ok: false, why: "empty" });
    this.done({ ok: true, blob: new Blob(this.parts, { type }), ms });
  }

  private cleanup() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.rec?.stream.getTracks().forEach((t) => t.stop());
    this.canvas = null;
  }
}
