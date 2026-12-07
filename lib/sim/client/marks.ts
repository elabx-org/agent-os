/**
 * Where a chat tapped or swiped, as the owner's picture shows it: a brief
 * ring at the spot, and a short trail for a swipe, so the owner sees what
 * the chat did. Pure: where on the picture, for how long, and the frames.
 * With reduced motion the ring stays still and only fades.
 */
import type { SimMarkMsg } from "../protocol";

/** A tap's ring is on screen this long */
export const RING_MS = 700;
/** A swipe's trail stays this long after its finger stops */
export const TRAIL_AFTER_MS = 600;
/** A swipe's finger is shown moving for at most this long */
export const TRAIL_MOVE_MAX_MS = 2000;
/** At most this many at once: the oldest go first */
export const MARKS_MAX = 6;
/** The ring's radius, CSS px */
export const RING_R = 18;

export interface PlacedMark {
  id: number;
  kind: "tap" | "swipe";
  /** On the picture's unturned box, CSS px */
  x: number;
  y: number;
  toX: number;
  toY: number;
  /** How long its finger moves (0 for a tap) */
  moveMs: number;
  /** How long it is on screen */
  lifeMs: number;
}

const toPx = (v: number, side: number) =>
  Math.round((Math.min(65535, Math.max(0, v)) / 65535) * side * 10) / 10;

/** A mark on a picture box w×h (before any turn: the layer turns with the picture) */
export function placeMark(
  m: SimMarkMsg,
  box: { w: number; h: number },
  id: number
): PlacedMark {
  const moveMs =
    m.kind === "swipe" ? Math.min(TRAIL_MOVE_MAX_MS, Math.max(0, m.ms)) : 0;
  return {
    id,
    kind: m.kind,
    x: toPx(m.x, box.w),
    y: toPx(m.y, box.h),
    toX: toPx(m.kind === "tap" ? m.x : m.toX, box.w),
    toY: toPx(m.kind === "tap" ? m.y : m.toY, box.h),
    moveMs,
    lifeMs: m.kind === "tap" ? RING_MS : moveMs + TRAIL_AFTER_MS,
  };
}

/** The marks on screen with one more: the newest MARKS_MAX */
export function addMark(list: readonly PlacedMark[], m: PlacedMark) {
  return [...list, m].slice(-MARKS_MAX);
}

/**
 * The ring's frames: it grows and fades; with reduced motion it only fades.
 * A swipe's ring follows its finger from start to end first
 */
export function ringFrames(m: PlacedMark, reduced: boolean): Keyframe[] {
  const at = (x: number, y: number) => `translate(${x}px, ${y}px)`;
  if (reduced)
    return [
      { opacity: 0.9, transform: at(m.toX, m.toY) },
      { opacity: 0, transform: at(m.toX, m.toY) },
    ];
  if (m.kind === "tap")
    return [
      { opacity: 0.95, transform: `${at(m.x, m.y)} scale(0.6)` },
      { opacity: 0, transform: `${at(m.x, m.y)} scale(1.6)` },
    ];
  const moved = m.lifeMs > 0 ? m.moveMs / m.lifeMs : 0;
  return [
    { opacity: 0.95, transform: `${at(m.x, m.y)} scale(0.8)`, offset: 0 },
    {
      opacity: 0.95,
      transform: `${at(m.toX, m.toY)} scale(0.8)`,
      offset: moved,
    },
    { opacity: 0, transform: `${at(m.toX, m.toY)} scale(1.4)`, offset: 1 },
  ];
}

/** A swipe's trail fades over its life (the same with reduced motion) */
export function trailFrames(): Keyframe[] {
  return [{ opacity: 0.8 }, { opacity: 0.8, offset: 0.5 }, { opacity: 0 }];
}
