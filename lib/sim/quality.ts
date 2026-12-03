/**
 * How sharp and how smooth the simulator's picture is: the step ladders,
 * the controller that steps down at once on a slow connection and back up
 * only after a calm, busy while, and the cap that keeps all the pictures on
 * one link under 8 Mbit/s. Pure: every method takes the time.
 */
import type { SimNet, SimPref } from "./protocol";

export interface H264Step {
  step: 1 | 2 | 3 | 4 | 5;
  label: string;
  /** Longest side; 0 = the simulator's own size */
  side: number;
  fps: number;
  bitrate: number;
  window: number;
  /** Extra passes over a still picture */
  refine: number;
}

export const H264_STEPS: readonly H264Step[] = [
  {
    step: 1,
    label: "Data saver",
    side: 684,
    fps: 15,
    bitrate: 300_000,
    window: 2,
    refine: 2,
  },
  {
    step: 2,
    label: "Low",
    side: 912,
    fps: 24,
    bitrate: 600_000,
    window: 2,
    refine: 2,
  },
  {
    step: 3,
    label: "Fair",
    side: 1368,
    fps: 30,
    bitrate: 1_200_000,
    window: 2,
    refine: 2,
  },
  {
    step: 4,
    label: "Good",
    side: 1368,
    fps: 60,
    bitrate: 2_500_000,
    window: 3,
    refine: 0,
  },
  {
    step: 5,
    label: "Sharp",
    side: 0,
    fps: 60,
    bitrate: 6_000_000,
    window: 3,
    refine: 0,
  },
];

export interface JpegStep {
  step: 0 | 1 | 2 | 3;
  label: string;
  side: number;
  quality: number;
  fps: number;
  window: number;
  /** bit/s, for the link cap */
  estimate: number;
}

export const JPEG_STEPS: readonly JpegStep[] = [
  {
    step: 0,
    label: "Stills",
    side: 684,
    quality: 50,
    fps: 1,
    window: 1,
    estimate: 350_000,
  },
  {
    step: 1,
    label: "Data saver",
    side: 684,
    quality: 40,
    fps: 3,
    window: 1,
    estimate: 500_000,
  },
  {
    step: 2,
    label: "Low",
    side: 684,
    quality: 50,
    fps: 5,
    window: 2,
    estimate: 1_000_000,
  },
  {
    step: 3,
    label: "Fair",
    side: 912,
    quality: 55,
    fps: 8,
    window: 2,
    estimate: 2_900_000,
  },
];

export const h264Step = (n: number): H264Step =>
  H264_STEPS[Math.min(5, Math.max(1, Math.round(n))) - 1];
export const jpegStep = (n: number): JpegStep =>
  JPEG_STEPS[Math.min(3, Math.max(0, Math.round(n)))];

export type Ladder = "h264" | "jpeg";

/** Where a viewer starts, and whether the owner pinned it there */
export function startStep(o: {
  ladder: Ladder;
  pref: SimPref;
  net: SimNet;
  /** 0: the decoder takes the native size */
  h264Max: number;
}): { step: number; pinned: boolean } {
  if (o.ladder === "jpeg") {
    if (o.pref === "saver") return { step: 1, pinned: true };
    if (o.pref === "sharp") return { step: 3, pinned: true };
    return { step: 3, pinned: false };
  }
  if (o.pref === "sharp")
    return { step: o.h264Max === 0 ? 5 : 4, pinned: true };
  if (o.pref === "saver") return { step: 1, pinned: true };
  const step = o.net === "slow" ? 2 : o.net === "cellular" ? 3 : 4;
  return { step, pinned: false };
}

export const DOWN_QUEUE_MS = 120;
export const DOWN_HOLD_MS = 500;
export const DOWN_RTT_MS = 400;
export const DOWN_OLDEST_MS = 1500;
export const DOWN_GAP_MS = 2000;
export const UP_CALM_MS = 6000;
export const UP_QUEUE_MS = 30;
export const SIZE_GAP_MS = 10_000;
export const MIN_RTT_WINDOW_MS = 10_000;

/**
 * One viewer's round trips: ackRtt = ack arrival - sent - decode time.
 * minRtt is the least in the last 10 s; queueDelay an average (0.25) of how
 * far each one is above it.
 */
export class RttMeter {
  private samples: { at: number; rtt: number }[] = [];
  queueDelay = 0;
  decodeMs = 0;
  encodeMs = 0;
  /** queueDelay above DOWN_QUEUE_MS since; null when not */
  highSince: number | null = null;
  /** Acks in a row over DOWN_RTT_MS */
  slowInRow = 0;
  /** Acks in the last second, for fps */
  private acked: number[] = [];
  measured = false;

  add(at: number, rtt: number, decodeMs: number, encodeMs = 0): void {
    const r = Math.max(0, rtt);
    this.samples.push({ at, rtt: r });
    while (this.samples.length && at - this.samples[0].at > MIN_RTT_WINDOW_MS)
      this.samples.shift();
    if (this.samples.length > 2000) this.samples.shift();
    const min = this.minRtt();
    const q = r - min;
    this.queueDelay = this.measured ? this.queueDelay * 0.75 + q * 0.25 : q;
    this.decodeMs = this.measured
      ? this.decodeMs * 0.75 + decodeMs * 0.25
      : decodeMs;
    this.encodeMs = this.measured
      ? this.encodeMs * 0.75 + encodeMs * 0.25
      : encodeMs;
    this.measured = true;
    if (this.queueDelay > DOWN_QUEUE_MS) this.highSince ??= at;
    else this.highSince = null;
    this.slowInRow = r > DOWN_RTT_MS ? this.slowInRow + 1 : 0;
    this.acked.push(at);
  }

  minRtt(): number {
    let m = Infinity;
    for (const s of this.samples) m = Math.min(m, s.rtt);
    return m === Infinity ? 0 : m;
  }

  fps(at: number): number {
    while (this.acked.length && at - this.acked[0] > 1000) this.acked.shift();
    return this.acked.length;
  }

  latencyMs(): number {
    const ms =
      this.minRtt() / 2 + this.queueDelay + this.encodeMs + this.decodeMs;
    return Math.max(0, Math.round(ms / 5) * 5);
  }

  /** The picture comes late: words, never colour alone */
  slowNow(): boolean {
    return this.queueDelay > DOWN_QUEUE_MS;
  }
}

export interface StepChange {
  step: number;
  /** The step whose size applies (it changes at most once per 10 s) */
  sizeStep: number;
}

/**
 * The step of one ladder for one pacer (H.264) or one JPEG viewer.
 * Auto only moves; a pinned pref never does.
 */
export class StepController {
  readonly ladder: Ladder;
  pref: SimPref;
  step: number;
  sizeStep: number;
  start: number;
  pinned: boolean;
  /** The highest step allowed: the decoder's size, and the link cap */
  ceiling: number;
  private capStep: number;
  private lastDown = -Infinity;
  private lastChange: number;
  private lastSize: number;
  private calmSince: number | null = null;
  private frames: number[] = [];

  constructor(o: {
    ladder: Ladder;
    pref: SimPref;
    net: SimNet;
    h264Max: number;
    now: number;
  }) {
    this.ladder = o.ladder;
    this.pref = o.pref;
    const s = startStep(o);
    this.step = s.step;
    this.sizeStep = s.step;
    this.start = s.step;
    this.pinned = s.pinned;
    this.ceiling = o.ladder === "jpeg" ? 3 : o.h264Max === 0 ? 5 : 4;
    this.capStep = this.ceiling;
    this.lastChange = o.now;
    // The first size is free; the next waits the usual gap
    this.lastSize = o.now;
  }

  private get floor(): number {
    return this.ladder === "jpeg" ? 0 : 1;
  }

  fpsCap(step = this.step): number {
    return this.ladder === "jpeg" ? jpegStep(step).fps : h264Step(step).fps;
  }

  private side(step: number): number {
    return this.ladder === "jpeg" ? jpegStep(step).side : h264Step(step).side;
  }

  /** A picture of this stream came from the helper (busy-screen check) */
  onFrame(at: number): void {
    this.frames.push(at);
    while (this.frames.length && at - this.frames[0] > UP_CALM_MS)
      this.frames.shift();
  }

  private busy(at: number): boolean {
    while (this.frames.length && at - this.frames[0] > UP_CALM_MS)
      this.frames.shift();
    return this.frames.length >= 0.5 * this.fpsCap() * (UP_CALM_MS / 1000);
  }

  setPref(
    pref: SimPref,
    net: SimNet,
    h264Max: number,
    at: number
  ): StepChange | null {
    this.pref = pref;
    const s = startStep({ ladder: this.ladder, pref, net, h264Max });
    this.pinned = s.pinned;
    this.start = s.step;
    this.calmSince = null;
    return this.moveTo(Math.min(s.step, this.allowed()), at, true);
  }

  /** The link cap: no higher than this */
  setCap(maxStep: number, at: number): StepChange | null {
    this.capStep = Math.max(this.floor, Math.min(this.ceiling, maxStep));
    if (this.step > this.allowed())
      return this.moveTo(this.allowed(), at, false);
    return null;
  }

  private allowed(): number {
    return Math.min(this.ceiling, this.capStep);
  }

  private moveTo(
    step: number,
    at: number,
    sizeNow: boolean
  ): StepChange | null {
    const next = Math.max(this.floor, Math.min(this.ceiling, step));
    const was = { step: this.step, sizeStep: this.sizeStep };
    this.step = next;
    if (next !== was.step) this.lastChange = at;
    this.applySize(at, sizeNow);
    return this.step !== was.step || this.sizeStep !== was.sizeStep
      ? { step: this.step, sizeStep: this.sizeStep }
      : null;
  }

  private applySize(at: number, now: boolean): void {
    if (this.sizeStep === this.step) return;
    if (this.side(this.sizeStep) === this.side(this.step)) {
      this.sizeStep = this.step;
      return;
    }
    if (now || at - this.lastSize >= SIZE_GAP_MS) {
      this.sizeStep = this.step;
      this.lastSize = at;
    }
  }

  /**
   * After an ack or on a tick: oldestUnackedMs is how long the oldest
   * picture still in flight has been on its way (0 when none)
   */
  check(
    at: number,
    meter: RttMeter,
    oldestUnackedMs: number
  ): StepChange | null {
    if (this.pinned) {
      const was = this.sizeStep;
      this.applySize(at, false);
      return was !== this.sizeStep
        ? { step: this.step, sizeStep: this.sizeStep }
        : null;
    }
    const down =
      (meter.highSince !== null && at - meter.highSince >= DOWN_HOLD_MS) ||
      meter.slowInRow >= 2 ||
      oldestUnackedMs > DOWN_OLDEST_MS;
    if (down) {
      this.calmSince = null;
      if (this.step > this.floor && at - this.lastDown >= DOWN_GAP_MS) {
        this.lastDown = at;
        meter.slowInRow = 0;
        return this.moveTo(this.step - 1, at, false);
      }
    } else if (meter.queueDelay < UP_QUEUE_MS && meter.measured) {
      this.calmSince ??= at;
      if (
        at - this.calmSince >= UP_CALM_MS &&
        at - this.lastChange >= UP_CALM_MS &&
        this.step < this.allowed() &&
        this.busy(at)
      ) {
        this.calmSince = at;
        return this.moveTo(this.step + 1, at, false);
      }
    } else {
      this.calmSince = null;
    }
    const was = this.sizeStep;
    this.applySize(at, false);
    return was !== this.sizeStep
      ? { step: this.step, sizeStep: this.sizeStep }
      : null;
  }

  label(): string {
    return this.ladder === "jpeg"
      ? jpegStep(this.step).label
      : h264Step(this.step).label;
  }

  /** Slow connection right now: shown in words */
  slow(meter: RttMeter): boolean {
    return meter.slowNow();
  }

  /**
   * Auto stepped down for a slow connection and not back up yet. Never for
   * a pinned pref, and not when only the link cap holds it down.
   */
  lowered(): boolean {
    return !this.pinned && this.step < Math.min(this.start, this.allowed());
  }
}

export const LINK_CAP_BPS = 8_000_000;

export interface CapInput {
  id: string;
  /** The highest step the session could use (5, or 4 when a decoder can't take the full size) */
  ceiling: number;
  /** H.264 viewers reached over the link (each gets its own copy) */
  h264Link: number;
  /** JPEG steps of the viewers reached over the link */
  jpegLink: number[];
}

/**
 * The highest H.264 step each session may use so that every picture on the
 * link together stays under 8 Mbit/s. A viewer on the Mac itself doesn't
 * count. The session with the most bits steps down first.
 */
export function linkCap(
  sessions: CapInput[],
  cap = LINK_CAP_BPS
): Map<string, number> {
  const steps = new Map(
    sessions.map((s) => [s.id, Math.max(1, Math.min(5, s.ceiling))])
  );
  const fixed = sessions.reduce(
    (n, s) => n + s.jpegLink.reduce((m, j) => m + jpegStep(j).estimate, 0),
    0
  );
  const total = () =>
    fixed +
    sessions.reduce(
      (n, s) => n + h264Step(steps.get(s.id)!).bitrate * s.h264Link,
      0
    );
  while (total() > cap) {
    let worst: CapInput | null = null;
    let worstBits = 0;
    for (const s of sessions) {
      const st = steps.get(s.id)!;
      if (st <= 1 || s.h264Link === 0) continue;
      const bits = h264Step(st).bitrate * s.h264Link;
      if (bits > worstBits) {
        worst = s;
        worstBits = bits;
      }
    }
    if (!worst) break;
    steps.set(worst.id, steps.get(worst.id)! - 1);
  }
  return steps;
}
