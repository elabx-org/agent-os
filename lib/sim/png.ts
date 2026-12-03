/**
 * Just enough PNG for a chat's screenshot, with Node's own zlib and no
 * other library: read an 8 or 16-bit, non-interlaced PNG into RGBA, turn it
 * by quarter turns, make it smaller, and write it out again. Used where the
 * Mac's picture must stand upright for a chat (the iPhone Duo's inner
 * screen, or a turned screen) or is too big to hand a model. Server only.
 */
import zlib from "node:zlib";
import { imageKind } from "./chat-rules";
import { jpegSize } from "./stills";

export interface Rgba {
  width: number;
  height: number;
  /** width * height * 4 bytes, row after row */
  data: Uint8Array;
}

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Larger than any simulator's screen; a bigger one is refused */
const SIDE_MAX = 8192;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(parts: Uint8Array[]): number {
  let c = 0xffffffff;
  for (const p of parts)
    for (let i = 0; i < p.length; i++)
      c = CRC_TABLE[(c ^ p[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** The picture in RGBA; null for anything this can't read */
export function decodePng(bytes: Uint8Array): Rgba | null {
  try {
    return decode(bytes);
  } catch {
    return null;
  }
}

function decode(bytes: Uint8Array): Rgba | null {
  if (bytes.length < 33 || SIG.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let color = -1;
  let palette: Uint8Array | null = null;
  let alpha: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (at + 12 <= bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const body = bytes.subarray(at + 8, at + 8 + len);
    if (body.length !== len) return null;
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      depth = body[8];
      color = body[9];
      if (body[10] !== 0 || body[11] !== 0 || body[12] !== 0) return null;
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") alpha = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    at += 12 + len;
  }
  if (!width || !height || width > SIDE_MAX || height > SIDE_MAX) return null;
  const channels =
    color === 0 ? 1 : color === 2 ? 3 : color === 3 ? 1 : color === 4 ? 2 : 4;
  if (![0, 2, 3, 4, 6].includes(color)) return null;
  if (color === 3 ? depth !== 8 || !palette : depth !== 8 && depth !== 16)
    return null;
  const bpp = channels * (depth / 8);
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat), {
    maxOutputLength: (stride + 1) * height + 1,
  });
  if (raw.length < (stride + 1) * height) return null;
  // Undo each row's filter in place
  const rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    if (f > 4) return null;
    const src = y * (stride + 1) + 1;
    const out = y * stride;
    const up = out - stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src + x];
      const a = x >= bpp ? rows[out + x - bpp] : 0;
      const b = y > 0 ? rows[up + x] : 0;
      const c = x >= bpp && y > 0 ? rows[up + x - bpp] : 0;
      rows[out + x] =
        f === 0
          ? v
          : f === 1
            ? v + a
            : f === 2
              ? v + b
              : f === 3
                ? v + ((a + b) >> 1)
                : v + paeth(a, b, c);
    }
  }
  const data = new Uint8Array(width * height * 4);
  const step = depth / 8;
  for (let i = 0, p = 0; i < width * height; i++, p += bpp) {
    const s = (k: number) => rows[p + k * step];
    const o = i * 4;
    if (color === 0) {
      data[o] = data[o + 1] = data[o + 2] = s(0);
      data[o + 3] = 255;
    } else if (color === 2) {
      data[o] = s(0);
      data[o + 1] = s(1);
      data[o + 2] = s(2);
      data[o + 3] = 255;
    } else if (color === 3) {
      const k = rows[p];
      data[o] = palette![k * 3] ?? 0;
      data[o + 1] = palette![k * 3 + 1] ?? 0;
      data[o + 2] = palette![k * 3 + 2] ?? 0;
      data[o + 3] = alpha && k < alpha.length ? alpha[k] : 255;
    } else if (color === 4) {
      data[o] = data[o + 1] = data[o + 2] = s(0);
      data[o + 3] = s(1);
    } else {
      data[o] = s(0);
      data[o + 1] = s(1);
      data[o + 2] = s(2);
      data[o + 3] = s(3);
    }
  }
  return { width, height, data };
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  const name = new Uint8Array([...type].map((c) => c.charCodeAt(0)));
  out.set(name, 4);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32([name, body]));
  return out;
}

/**
 * RGBA out as a PNG: opaque pictures as RGB, each row with the filter that
 * leaves the smallest sum (the usual rule of thumb)
 */
export function encodePng(img: Rgba): Uint8Array {
  const { width, height, data } = img;
  let opaque = true;
  for (let i = 3; i < data.length; i += 4)
    if (data[i] !== 255) {
      opaque = false;
      break;
    }
  const bpp = opaque ? 3 : 4;
  const stride = width * bpp;
  const rows = new Uint8Array(stride * height);
  for (let i = 0, o = 0; i < width * height; i++) {
    rows[o++] = data[i * 4];
    rows[o++] = data[i * 4 + 1];
    rows[o++] = data[i * 4 + 2];
    if (!opaque) rows[o++] = data[i * 4 + 3];
  }
  const out = new Uint8Array((stride + 1) * height);
  const cand = Array.from({ length: 5 }, () => new Uint8Array(stride));
  for (let y = 0; y < height; y++) {
    const cur = y * stride;
    const up = cur - stride;
    let best = 0;
    let bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const row = cand[f];
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const v = rows[cur + x];
        const a = x >= bpp ? rows[cur + x - bpp] : 0;
        const b = y > 0 ? rows[up + x] : 0;
        const c = x >= bpp && y > 0 ? rows[up + x - bpp] : 0;
        const r =
          (f === 0
            ? v
            : f === 1
              ? v - a
              : f === 2
                ? v - b
                : f === 3
                  ? v - ((a + b) >> 1)
                  : v - paeth(a, b, c)) & 0xff;
        row[x] = r;
        sum += r < 128 ? r : 256 - r;
      }
      if (sum < bestSum) {
        bestSum = sum;
        best = f;
      }
    }
    out[y * (stride + 1)] = best;
    out.set(cand[best], y * (stride + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = opaque ? 2 : 6;
  const idat = zlib.deflateSync(out, { level: 9 });
  const parts = [
    new Uint8Array(SIG),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", new Uint8Array(0)),
  ];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  return all;
}

/**
 * Turned clockwise by quarter turns: the picture as it stands after the
 * turn (the same turn the viewers give the live picture)
 */
export function turnRgba(img: Rgba, turn: number): Rgba {
  const t = (((turn | 0) % 4) + 4) % 4;
  if (t === 0) return img;
  const { width: w, height: h, data } = img;
  const W = t % 2 === 1 ? h : w;
  const H = t % 2 === 1 ? w : h;
  const out = new Uint8Array(data.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // Where (x, y) lands once turned
      const nx = t === 1 ? h - 1 - y : t === 2 ? w - 1 - x : y;
      const ny = t === 1 ? x : t === 2 ? h - 1 - y : w - 1 - x;
      const s = (y * w + x) * 4;
      const d = (ny * W + nx) * 4;
      out[d] = data[s];
      out[d + 1] = data[s + 1];
      out[d + 2] = data[s + 2];
      out[d + 3] = data[s + 3];
    }
  return { width: W, height: H, data: out };
}

/** Made smaller to width x height, each new pixel the mean of the ones it covers */
export function shrinkRgba(img: Rgba, width: number, height: number): Rgba {
  const W = Math.max(1, Math.min(img.width, Math.round(width)));
  const H = Math.max(1, Math.min(img.height, Math.round(height)));
  if (W === img.width && H === img.height) return img;
  const { width: w, height: h, data } = img;
  const out = new Uint8Array(W * H * 4);
  for (let ty = 0; ty < H; ty++) {
    const y0 = Math.floor((ty * h) / H);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * h) / H));
    for (let tx = 0; tx < W; tx++) {
      const x0 = Math.floor((tx * w) / W);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * w) / W));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const s = (y * w + x) * 4;
          r += data[s];
          g += data[s + 1];
          b += data[s + 2];
          a += data[s + 3];
        }
      const n = (y1 - y0) * (x1 - x0);
      const d = (ty * W + tx) * 4;
      out[d] = Math.round(r / n);
      out[d + 1] = Math.round(g / n);
      out[d + 2] = Math.round(b / n);
      out[d + 3] = Math.round(a / n);
    }
  }
  return { width: W, height: H, data: out };
}

export interface FittedShot {
  data: Uint8Array;
  mime: "image/png" | "image/jpeg";
  width: number;
  height: number;
}

/** How many times a picture is made smaller before giving up */
const FIT_TRIES = 5;

/**
 * A still as a chat gets it: turned upright by `turn` quarter turns, no
 * longer than `longSide` (when given) and never over `max` bytes (made
 * smaller until it fits). A PNG is read and written again only when one
 * of those needs it. A JPEG can only pass as it is (unturned, small
 * enough). Null when it can't be made to fit.
 */
export function fitShot(
  bytes: Uint8Array,
  o: { turn: number; max: number; longSide?: number }
): FittedShot | null {
  const kind = imageKind(bytes);
  if (kind === "jpeg") {
    const size = jpegSize(bytes);
    return size && o.turn % 4 === 0 && bytes.length <= o.max
      ? { data: bytes, mime: "image/jpeg", ...size }
      : null;
  }
  if (kind !== "png" || bytes.length < 24) return null;
  const head = new DataView(bytes.buffer, bytes.byteOffset, 24);
  const size = { width: head.getUint32(16), height: head.getUint32(20) };
  const tooLong =
    o.longSide !== undefined && Math.max(size.width, size.height) > o.longSide;
  if (o.turn % 4 === 0 && !tooLong && bytes.length <= o.max)
    return size.width > 0 && size.height > 0
      ? { data: bytes, mime: "image/png", ...size }
      : null;
  let img = decodePng(bytes);
  if (!img) return null;
  img = turnRgba(img, o.turn);
  if (tooLong) {
    const k = o.longSide! / Math.max(img.width, img.height);
    img = shrinkRgba(img, img.width * k, img.height * k);
  }
  for (let i = 0; i < FIT_TRIES; i++) {
    const data = encodePng(img);
    if (data.length <= o.max)
      return {
        data,
        mime: "image/png",
        width: img.width,
        height: img.height,
      };
    const k = Math.sqrt(o.max / data.length) * 0.9;
    img = shrinkRgba(img, img.width * k, img.height * k);
  }
  return null;
}
