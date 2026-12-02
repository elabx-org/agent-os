/**
 * The still-picture fallback (no helper, or an Xcode it doesn't support):
 * simctl's screenshot every 2 s, sent to the page as the same JPEG message
 * the helper sends. Pure: the JPEG's size, and the frame around it.
 */
import type { VideoConfig, VideoFrame } from "./types";

/** Width and height from a JPEG's SOF0, SOF1 or SOF2 marker; null when unreadable */
export function jpegSize(
  b: Uint8Array
): { width: number; height: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return null;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (i + 9 > b.length) return null;
      const height = (b[i + 5] << 8) | b[i + 6];
      const width = (b[i + 7] << 8) | b[i + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += 2 + len;
  }
  return null;
}

/** A still as a JPEG picture message's fields */
export function jpegViewerFrame(
  seq: number,
  data: Uint8Array,
  width: number,
  height: number,
  captureUs: number
): VideoFrame {
  return {
    stream: "jpeg",
    seq,
    key: true,
    refine: false,
    forced: false,
    skipped: 0,
    captureUs,
    encodeUs: 0,
    width,
    height,
    data,
  };
}

/** The JPEG stream's VIDEO_CONFIG for stills of this size */
export function stillsConfig(width: number, height: number): VideoConfig {
  return {
    stream: "jpeg",
    codec: "jpeg",
    width,
    height,
    surfaceWidth: width,
    surfaceHeight: height,
    encoder: null,
    hardware: null,
  };
}

/** At most this many screenshots a second for the whole Mac */
export class StillLimiter {
  private times: number[] = [];
  constructor(private readonly perSecond = 2) {}
  allow(at: number): boolean {
    this.times = this.times.filter((t) => at - t < 1000);
    if (this.times.length >= this.perSecond) return false;
    this.times.push(at);
    return true;
  }
}
