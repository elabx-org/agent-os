/**
 * Touch, mouse and pen on the simulator's picture, as the simulator's own
 * points: the picture keeps the device's shape inside whatever box it is
 * given (letterboxed), a press outside the picture does nothing, and a
 * finger that slides off it stays on the edge. Pure, so the tests drive it.
 */
import { toFraction } from "../wire";
import { encodeViewerTouch } from "../protocol";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The picture inside a box of boxW x boxH, keeping surfaceW:surfaceH,
 * centred. Whole pixels, so the canvas lands on the pixel grid
 */
export function contentRect(
  boxW: number,
  boxH: number,
  surfaceW: number,
  surfaceH: number
): Rect {
  if (!(boxW > 0 && boxH > 0 && surfaceW > 0 && surfaceH > 0))
    return { x: 0, y: 0, w: 0, h: 0 };
  const scale = Math.min(boxW / surfaceW, boxH / surfaceH);
  const w = Math.max(1, Math.floor(surfaceW * scale));
  const h = Math.max(1, Math.floor(surfaceH * scale));
  return {
    x: Math.floor((boxW - w) / 2),
    y: Math.floor((boxH - h) / 2),
    w,
    h,
  };
}

export interface Point {
  /** 0..65535 across the screen */
  x: number;
  /** 0..65535 down the screen */
  y: number;
}

/** Whether a point in the box lands on the picture */
export function inside(px: number, py: number, rect: Rect): boolean {
  return (
    rect.w > 0 &&
    rect.h > 0 &&
    px >= rect.x &&
    py >= rect.y &&
    px <= rect.x + rect.w &&
    py <= rect.y + rect.h
  );
}

/**
 * A point in the box (px, py from its top left, in CSS pixels) as the
 * simulator's fraction of its screen, clamped to the picture's edges
 */
export function toPoint(px: number, py: number, rect: Rect): Point {
  const cx = Math.min(rect.x + rect.w, Math.max(rect.x, px));
  const cy = Math.min(rect.y + rect.h, Math.max(rect.y, py));
  return {
    x: toFraction(cx - rect.x, rect.w),
    y: toFraction(cy - rect.y, rect.h),
  };
}

/** What a pointer event says, as the tracker needs it */
export interface PointerIn {
  pointerId: number;
  isPrimary: boolean;
  pointerType: string;
  /** The button that changed (0 the main one); -1 on a move */
  button: number;
  /** In the box, CSS pixels */
  px: number;
  py: number;
}

/**
 * One finger at a time. A down on the picture starts it, moves keep only
 * the latest until flush() (once a frame), and up, cancel or losing the
 * pointer end it at the last point. Returns the 16-byte messages to send.
 */
export class TouchTracker {
  private id: number | null = null;
  private last: Point | null = null;
  private pending: Point | null = null;

  get active(): boolean {
    return this.id !== null;
  }

  down(e: PointerIn, rect: Rect): Uint8Array | null {
    if (!e.isPrimary || this.id !== null) return null;
    if (e.pointerType === "mouse" && e.button !== 0) return null;
    if (!inside(e.px, e.py, rect)) return null;
    this.id = e.pointerId;
    this.last = toPoint(e.px, e.py, rect);
    this.pending = null;
    return encodeViewerTouch("down", this.last.x, this.last.y);
  }

  /** A move is held until flush(): at most one is sent each frame */
  move(e: PointerIn, rect: Rect): void {
    if (e.pointerId !== this.id) return;
    const p = toPoint(e.px, e.py, rect);
    if (this.last && p.x === this.last.x && p.y === this.last.y) return;
    this.pending = p;
  }

  flush(): Uint8Array | null {
    if (this.id === null || !this.pending) return null;
    this.last = this.pending;
    this.pending = null;
    return encodeViewerTouch("move", this.last.x, this.last.y);
  }

  /** Up, cancel or a lost pointer: the finger lifts at its last point */
  up(
    e: Pick<PointerIn, "pointerId">,
    rect: Rect | null,
    at?: Pick<PointerIn, "px" | "py">
  ): Uint8Array[] {
    if (e.pointerId !== this.id) return [];
    const out: Uint8Array[] = [];
    const moved = this.flush();
    if (moved) out.push(moved);
    let p = this.last!;
    if (at && rect) {
      const q = toPoint(at.px, at.py, rect);
      if (q.x !== p.x || q.y !== p.y) {
        p = q;
        out.push(encodeViewerTouch("move", p.x, p.y));
      }
    }
    out.push(encodeViewerTouch("up", p.x, p.y));
    this.id = null;
    this.last = null;
    this.pending = null;
    return out;
  }

  /** The panel goes away mid-gesture: lift the finger */
  release(): Uint8Array | null {
    if (this.id === null || !this.last) return null;
    const p = this.pending ?? this.last;
    this.id = null;
    this.last = null;
    this.pending = null;
    return encodeViewerTouch("up", p.x, p.y);
  }
}
