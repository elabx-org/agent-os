/**
 * The picture on the page: H.264 through WebCodecs (a secure page whose
 * decoder takes it), JPEG through createImageBitmap otherwise, drawn on one
 * canvas at the next animation frame, newest only. Every picture received
 * is acked exactly once, after the decoder or the image is done with it,
 * so the machine's window keeps moving and nothing old is ever shown.
 * Every VideoFrame and ImageBitmap is closed.
 */
import type { VideoConfig } from "../types";
import {
  AckBook,
  ErrorWindow,
  PictureGate,
  parsePicture,
  sizeOk,
} from "./frames";

export interface PictureSize {
  /** The device screen's shape, in its own points */
  surfaceWidth: number;
  surfaceHeight: number;
  /** The decoded picture */
  width: number;
  height: number;
}

export interface SimPictureOptions {
  ack(stream: "v" | "j", seq: number, decodeMs: number): void;
  /** Ask the machine for a key frame */
  sync(): void;
  /** The shape changed (first picture, a size step, another device) */
  onSize(size: PictureSize): void;
  /** The first picture was drawn since attach or a reconnect */
  onDrawn(): void;
  /** Three decoder errors in ten seconds: this page goes to JPEG */
  onBroken(): void;
}

type Drawable = VideoFrame | ImageBitmap;

/** Pictures held while the decoder is set up (more than any window) */
const QUEUE_MAX = 8;

const now = () => performance.now();

export class SimPicture {
  private canvas: HTMLCanvasElement | null = null;
  /** The canvas let go of while no other is attached */
  private kept: HTMLCanvasElement | null = null;
  /** A picture of this connection is on the canvas (or the kept one) */
  private hasPicture = false;
  private ctx: CanvasRenderingContext2D | null = null;
  private decoder: VideoDecoder | null = null;
  private h264Config: VideoConfig | null = null;
  private waitingKey = true;
  private syncSent = false;
  private acks = new AckBook();
  private errors = new ErrorWindow();
  private pending: Drawable | null = null;
  private raf = 0;
  private jpegNewest = 0;
  private drawnOnce = false;
  private size: PictureSize | null = null;
  private closed = false;
  /** The decoder is configured for the current shape */
  private ready = false;
  private configGen = 0;
  private queue: { seq: number; key: boolean; data: Uint8Array }[] = [];
  /** What a machine may make this page decode (sizes, and how many at once) */
  private gate = new PictureGate();

  constructor(private readonly opts: SimPictureOptions) {}

  /** The canvas the picture is on now (a clip records from it) */
  get drawnOn(): HTMLCanvasElement | null {
    return this.canvas ?? this.kept;
  }

  attach(canvas: HTMLCanvasElement | null) {
    // The picture last shown, for a canvas that replaces this one (the page
    // changing shape, as on a Duo unfolding): a still screen sends nothing
    // new, so without it the new canvas would stay black
    const before = this.canvas ?? this.kept;
    this.kept = canvas ? null : before;
    this.canvas = canvas;
    this.ctx = canvas?.getContext("2d", { alpha: false }) ?? null;
    this.drawnOnce = false;
    if (
      canvas &&
      this.ctx &&
      before &&
      before !== canvas &&
      this.hasPicture &&
      sizeOk(before.width, before.height)
    ) {
      canvas.width = before.width;
      canvas.height = before.height;
      this.ctx.drawImage(before, 0, 0);
      this.drawnOnce = true;
      this.opts.onDrawn();
    }
  }

  get shape(): PictureSize | null {
    return this.size;
  }

  /** A new connection: the old pictures are gone, a key frame comes */
  reset() {
    this.waitingKey = true;
    this.syncSent = false;
    this.drawnOnce = false;
    this.hasPicture = false;
    this.jpegNewest = 0;
    // Pictures from the old socket are never acked on the new one
    this.acks.drain(now());
    this.queue = [];
    if (this.decoder && this.decoder.state !== "closed") {
      try {
        this.decoder.reset();
      } catch {}
      this.configure();
    }
  }

  /** A binary message from the machine */
  handle(bytes: Uint8Array) {
    if (this.closed) return;
    const p = parsePicture(bytes);
    if (!p) return;
    if (p.kind === "config") {
      // A config past a sane size is ignored: its pictures are dropped
      if (!this.gate.config(p.config)) return;
      this.setShape(p.config);
      if (p.config.stream === "h264") {
        const same =
          this.h264Config &&
          this.h264Config.codec === p.config.codec &&
          this.h264Config.width === p.config.width &&
          this.h264Config.height === p.config.height;
        this.h264Config = p.config;
        if (!same || !this.decoder || this.decoder.state === "closed") {
          this.flushDecoder();
          this.configure();
        }
        this.waitingKey = true;
        this.syncSent = false;
      }
      return;
    }
    if (p.kind === "jpeg") {
      if (!this.gate.take(p)) {
        this.opts.ack("j", p.seq, 0);
        return;
      }
      this.jpeg(p.seq, p.data);
      return;
    }
    // H.264: nothing decodes before a key frame
    if (!this.h264Config || (this.waitingKey && !p.key)) {
      this.opts.ack("v", p.seq, 0);
      this.askKey();
      return;
    }
    // Not its config's size, or more than any window at once: dropped, and
    // the next picture waits for a key so nothing broken is drawn
    const holding = (this.decoder?.decodeQueueSize ?? 0) + this.queue.length;
    if (!this.gate.take(p, holding)) {
      this.opts.ack("v", p.seq, 0);
      this.waitingKey = true;
      this.askKey();
      return;
    }
    this.waitingKey = false;
    this.syncSent = false;
    this.acks.begin(p.seq, now());
    if (!this.ready) {
      // Held while the decoder is being set up: at most a window's worth
      if (this.queue.length >= QUEUE_MAX) {
        const old = this.queue.shift()!;
        const ms = this.acks.finish(old.seq, now());
        this.opts.ack("v", old.seq, ms ?? 0);
        this.waitingKey = true;
        this.askKey();
      }
      this.queue.push(p);
      return;
    }
    this.decodeChunk(p);
  }

  private decodeChunk(p: { seq: number; key: boolean; data: Uint8Array }) {
    try {
      this.decoder!.decode(
        new EncodedVideoChunk({
          type: p.key ? "key" : "delta",
          timestamp: p.seq,
          data: p.data,
        })
      );
    } catch {
      this.decodeError();
    }
  }

  private askKey() {
    if (this.syncSent) return;
    this.syncSent = true;
    this.opts.sync();
  }

  private setShape(c: VideoConfig) {
    const next: PictureSize = {
      surfaceWidth: c.surfaceWidth,
      surfaceHeight: c.surfaceHeight,
      width: c.width,
      height: c.height,
    };
    const s = this.size;
    if (
      !s ||
      s.surfaceWidth !== next.surfaceWidth ||
      s.surfaceHeight !== next.surfaceHeight ||
      s.width !== next.width ||
      s.height !== next.height
    ) {
      this.size = next;
      this.opts.onSize(next);
    }
  }

  /**
   * Sets the decoder up for the current H.264 shape: hardware when the
   * browser takes it, else whatever it has. Pictures wait in the queue
   */
  private configure() {
    const c = this.h264Config;
    if (!c || typeof VideoDecoder !== "function") return;
    const gen = ++this.configGen;
    this.ready = false;
    const base: VideoDecoderConfig = {
      codec: c.codec,
      codedWidth: c.width,
      codedHeight: c.height,
      optimizeForLatency: true,
      hardwareAcceleration: "prefer-hardware",
    };
    const plain: VideoDecoderConfig = {
      ...base,
      hardwareAcceleration: "no-preference",
    };
    void VideoDecoder.isConfigSupported(base)
      .then(
        (r) => (r.supported ? base : plain),
        () => plain
      )
      .then((use) => {
        if (gen !== this.configGen || this.closed) return;
        if (!this.decoder || this.decoder.state === "closed")
          this.decoder = new VideoDecoder({
            output: (frame) => this.output(frame),
            error: () => this.decodeError(),
          });
        try {
          this.decoder.configure(use);
        } catch {
          this.decodeError();
          return;
        }
        this.ready = true;
        const queued = this.queue;
        this.queue = [];
        for (const q of queued) this.decodeChunk(q);
      });
  }

  /** Every picture in or waiting for the decoder is done: ack them */
  private flushDecoder() {
    this.queue = [];
    for (const { seq, ms } of this.acks.drain(now()))
      this.opts.ack("v", seq, ms);
  }

  private decodeError() {
    if (this.closed) return;
    this.flushDecoder();
    if (this.errors.add(now())) {
      this.opts.onBroken();
      return;
    }
    try {
      this.decoder?.close();
    } catch {}
    this.decoder = null;
    this.ready = false;
    this.configure();
    this.waitingKey = true;
    this.syncSent = false;
    this.askKey();
  }

  private output(frame: VideoFrame) {
    const seq = frame.timestamp;
    const ms = this.acks.finish(seq, now());
    if (
      this.closed ||
      !this.gate.fits("h264", frame.displayWidth, frame.displayHeight)
    ) {
      frame.close();
      if (!this.closed && ms !== null) this.opts.ack("v", seq, ms);
      return;
    }
    this.show(frame);
    if (ms !== null) this.opts.ack("v", seq, ms);
  }

  private jpeg(seq: number, data: Uint8Array) {
    const started = now();
    this.jpegNewest = Math.max(this.jpegNewest, seq);
    const blob = new Blob([data as BlobPart], { type: "image/jpeg" });
    createImageBitmap(blob).then(
      (bmp) => {
        this.gate.done("jpeg");
        if (
          this.closed ||
          seq < this.jpegNewest ||
          !this.gate.fits("jpeg", bmp.width, bmp.height)
        )
          bmp.close();
        else this.show(bmp);
        this.opts.ack("j", seq, Math.min(10000, now() - started));
      },
      () => {
        this.gate.done("jpeg");
        this.opts.ack("j", seq, Math.min(10000, now() - started));
      }
    );
  }

  /** Keep only the newest; draw it at the next animation frame */
  private show(d: Drawable) {
    if (this.pending) this.pending.close();
    this.pending = d;
    if (!this.raf)
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.draw();
      });
  }

  private draw() {
    const d = this.pending;
    this.pending = null;
    if (!d) return;
    const canvas = this.canvas;
    const ctx = this.ctx;
    const w = "displayWidth" in d ? d.displayWidth : d.width;
    const h = "displayHeight" in d ? d.displayHeight : d.height;
    if (canvas && ctx && sizeOk(w, h)) {
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.drawImage(d, 0, 0, w, h);
      this.hasPicture = true;
      if (!this.drawnOnce) {
        this.drawnOnce = true;
        this.opts.onDrawn();
      }
    }
    d.close();
  }

  close() {
    this.closed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.pending?.close();
    this.pending = null;
    try {
      if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    } catch {}
    this.decoder = null;
    this.acks.drain(now());
    this.canvas = null;
    this.ctx = null;
  }
}
