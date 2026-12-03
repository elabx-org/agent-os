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

/** Quarter turns clockwise the picture is shown at (0: as the Mac sends it) */
export type Turn = 0 | 1 | 2 | 3;

export function isTurn(v: unknown): v is Turn {
  return v === 0 || v === 1 || v === 2 || v === 3;
}

/**
 * The picture turned inside a box. `shown` is where it is seen; `canvas`
 * is the canvas's own unturned box, centred on the same spot, which CSS
 * then rotates by the turn. With no turn the two are the same.
 */
export function turnedRects(
  boxW: number,
  boxH: number,
  surfaceW: number,
  surfaceH: number,
  turn: Turn
): { shown: Rect; canvas: Rect } {
  const side = turn % 2 === 1;
  const shown = side
    ? contentRect(boxW, boxH, surfaceH, surfaceW)
    : contentRect(boxW, boxH, surfaceW, surfaceH);
  if (!side) return { shown, canvas: shown };
  return {
    shown,
    canvas: {
      x: shown.x + (shown.w - shown.h) / 2,
      y: shown.y + (shown.h - shown.w) / 2,
      w: shown.h,
      h: shown.w,
    },
  };
}

/** The picture sizes a viewer can pick: 1 fills the panel */
export const SIM_ZOOMS = [1, 0.8, 0.6, 0.45] as const;

/** A rectangle made smaller about its own middle (zoom 1: the same one) */
export function zoomRect(r: Rect, zoom: number): Rect {
  const z = Number.isFinite(zoom) ? Math.min(1, Math.max(0.25, zoom)) : 1;
  if (z === 1) return r;
  const w = r.w * z;
  const h = r.h * z;
  return { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w, h };
}

/**
 * A point on the turned picture as the same point on the unturned canvas
 * box, so everything after it works as if nothing were turned
 */
export function unturn(
  px: number,
  py: number,
  canvas: Rect,
  turn: Turn
): { px: number; py: number } {
  if (turn === 0) return { px, py };
  const ox = canvas.x + canvas.w / 2;
  const oy = canvas.y + canvas.h / 2;
  const dx = px - ox;
  const dy = py - oy;
  if (turn === 1) return { px: ox + dy, py: oy - dx };
  if (turn === 2) return { px: ox - dx, py: oy - dy };
  return { px: ox - dy, py: oy + dx };
}

export const SIM_TURN_KEY = "agentos:sim-turn-extra";

/**
 * The quarter turns the owner added per simulator on this device (with
 * Rotate), on top of the turn the Mac reports. Anything odd is dropped
 */
export function parseTurns(
  raw: string | null | undefined
): Record<string, Turn> {
  const out: Record<string, Turn> = {};
  if (!raw) return out;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return out;
    for (const [k, t] of Object.entries(v).slice(0, 200))
      if (/^[0-9A-Fa-f-]{36}$/.test(k) && isTurn(t)) out[k] = t;
  } catch {}
  return out;
}

/**
 * The turn the picture is shown with: the screen's own turn as the Mac
 * reports it, plus the quarter turns the owner added with Rotate
 */
export function effectiveTurn(
  extra: Turn | undefined,
  auto: Turn | undefined
): Turn {
  return (((extra ?? 0) + (auto ?? 0)) % 4) as Turn;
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
