/**
 * The ack window, enforced here and nowhere else: a viewer is never sent a
 * picture while W of its pictures are still unacknowledged, so at most W
 * are ever in flight between the Mac and its screen, and nothing is queued
 * in Node. Also: which viewer paces the helper, when a viewer that fell
 * behind waits for a key frame (catch-up), and when it has stalled.
 * Pure: every function takes the time.
 */

export const CATCH_UP_AGE_MS = 1000;
export const FORCED_KEY_GAP_MS = 3000;
export const CATCH_UPS_TO_JPEG = 3;
export const CATCH_UP_SPAN_MS = 30_000;
export const STALL_MS = 10_000;
export const PACER_INPUT_MS = 60_000;

export interface Pace {
  /** seq → when it was sent, for pictures not yet acknowledged */
  unacked: Map<number, number>;
  /** The highest seq sent on this stream */
  sentSeq: number;
  /** The highest seq acknowledged */
  ackedSeq: number;
  lastAckAt: number | null;
  badAcks: number;
}

export const newPace = (): Pace => ({
  unacked: new Map(),
  sentSeq: 0,
  ackedSeq: 0,
  lastAckAt: null,
  badAcks: 0,
});

/** A new helper numbers from 1 again: forget what was in flight */
export function resetPace(p: Pace): void {
  p.unacked.clear();
  p.sentSeq = 0;
  p.ackedSeq = 0;
}

export interface PaceViewer {
  id: string;
  visible: boolean;
  mode: "h264" | "jpeg";
  v: Pace;
  j: Pace;
  /** Waiting for a key frame: no more deltas until one */
  catchUp: boolean;
  catchUpTimes: number[];
}

/** Room for one more picture under the window */
export const hasRoom = (p: Pace, w: number): boolean => p.unacked.size < w;

function sent(p: Pace, seq: number, at: number): void {
  p.unacked.set(seq, at);
  if (seq > p.sentSeq) p.sentSeq = seq;
}

export type Offer = "sent" | "skip" | "catch_up";

/**
 * An H.264 picture for one viewer: "sent" means send it now. "catch_up":
 * it just fell behind (a delta it can't take), so it now waits for a key.
 */
export function offerH264(
  viewer: PaceViewer,
  frame: { seq: number; key: boolean },
  w: number,
  at: number
): Offer {
  if (!viewer.visible || viewer.mode !== "h264") return "skip";
  if (frame.seq <= viewer.v.sentSeq) return "skip";
  if (viewer.catchUp) {
    if (frame.key && hasRoom(viewer.v, w)) {
      viewer.catchUp = false;
      sent(viewer.v, frame.seq, at);
      return "sent";
    }
    return "skip";
  }
  if (!hasRoom(viewer.v, w)) {
    viewer.catchUp = true;
    return "catch_up";
  }
  sent(viewer.v, frame.seq, at);
  return "sent";
}

/**
 * A JPEG for one viewer: every one stands alone, so only room matters.
 * anyMode: still pictures, which every viewer takes
 */
export function offerJpeg(
  viewer: PaceViewer,
  seq: number,
  w: number,
  at: number,
  anyMode = false
): boolean {
  if (!viewer.visible || (viewer.mode !== "jpeg" && !anyMode)) return false;
  if (seq <= viewer.j.sentSeq || !hasRoom(viewer.j, w)) return false;
  sent(viewer.j, seq, at);
  return true;
}

/**
 * An ack: only within (acked, sent], and it acknowledges everything up to
 * it. Returns when that picture was sent, or null for a bad ack (counted).
 */
export function ack(p: Pace, seq: number, at: number): number | null {
  if (seq <= p.ackedSeq || seq > p.sentSeq) {
    p.badAcks++;
    return null;
  }
  const sentAt = p.unacked.get(seq) ?? null;
  for (const s of [...p.unacked.keys()]) if (s <= seq) p.unacked.delete(s);
  p.ackedSeq = seq;
  p.lastAckAt = at;
  if (sentAt === null) p.badAcks++;
  return sentAt;
}

/** How long the oldest unacknowledged picture has been on its way */
export function oldestAge(p: Pace, at: number): number {
  let oldest = Infinity;
  for (const t of p.unacked.values()) oldest = Math.min(oldest, t);
  return oldest === Infinity ? 0 : at - oldest;
}

/** A follower whose pictures have waited over a second: it waits for a key */
export function fellBehind(viewer: PaceViewer, at: number): boolean {
  return (
    viewer.mode === "h264" &&
    !viewer.catchUp &&
    oldestAge(viewer.v, at) > CATCH_UP_AGE_MS
  );
}

/**
 * Notes a catch-up; true when this is the third in 30 s, and the viewer
 * should get JPEG for the rest of its connection
 */
export function noteCatchUp(viewer: PaceViewer, at: number): boolean {
  viewer.catchUpTimes = viewer.catchUpTimes.filter(
    (t) => at - t < CATCH_UP_SPAN_MS
  );
  viewer.catchUpTimes.push(at);
  return viewer.catchUpTimes.length >= CATCH_UPS_TO_JPEG;
}

/** Unacked pictures and no ack for 10 s: the viewer is closed (4408) */
export function stalled(p: Pace, at: number): boolean {
  if (p.unacked.size === 0) return false;
  const since = Math.max(p.lastAckAt ?? -Infinity, oldestSentAt(p));
  return at - since > STALL_MS;
}

function oldestSentAt(p: Pace): number {
  let oldest = Infinity;
  for (const t of p.unacked.values()) oldest = Math.min(oldest, t);
  return oldest;
}

/** At most one forced key frame per 3 s per device; a join or reconnect skips the wait */
export class KeyLimiter {
  private last = -Infinity;
  allow(at: number, join = false): boolean {
    if (!join && at - this.last < FORCED_KEY_GAP_MS) return false;
    this.last = at;
    return true;
  }
}

export interface PacerCandidate {
  id: string;
  visible: boolean;
  mode: "h264" | "jpeg";
  /** The owner's last touch or key from it */
  lastInputAt: number | null;
  focused: boolean;
  focusedAt: number | null;
  /** w × h × dpr² */
  area: number;
  joinedAt: number;
}

/**
 * The viewer whose acks pace the helper: among visible H.264 viewers, the
 * one the owner used last (within a minute), else the last focused, else
 * the biggest screen, the earliest joined on a tie
 */
export function choosePacer(list: PacerCandidate[], at: number): string | null {
  const c = list.filter((v) => v.visible && v.mode === "h264");
  if (!c.length) return null;
  const byInput = c
    .filter(
      (v) => v.lastInputAt !== null && at - v.lastInputAt <= PACER_INPUT_MS
    )
    .sort((a, b) => b.lastInputAt! - a.lastInputAt! || a.joinedAt - b.joinedAt);
  if (byInput.length) return byInput[0].id;
  const byFocus = c
    .filter((v) => v.focused)
    .sort(
      (a, b) =>
        (b.focusedAt ?? 0) - (a.focusedAt ?? 0) || a.joinedAt - b.joinedAt
    );
  if (byFocus.length) return byFocus[0].id;
  return [...c].sort((a, b) => b.area - a.area || a.joinedAt - b.joinedAt)[0]
    .id;
}

/**
 * How far the helper's H.264 stream may be acknowledged: up to the pacer's
 * ack, or to the newest picture when the pacer has nothing in flight (it
 * skipped them: hidden, catching up), so the helper never waits on a
 * picture nobody will acknowledge. Never backwards.
 */
export function helperAckTarget(
  pacer: Pace | null,
  newestSeq: number,
  helperAcked: number
): number | null {
  const target = pacer && pacer.unacked.size > 0 ? pacer.ackedSeq : newestSeq;
  return target > helperAcked ? target : null;
}
