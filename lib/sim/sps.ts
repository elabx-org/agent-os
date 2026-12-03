/**
 * The simulator helper's H.264 comes from VideoToolbox, whose stream header
 * (the SPS) doesn't say how many pictures a decoder must hold before it may
 * show one. A hardware decoder then assumes the most the level allows and
 * shows nothing until that many have arrived. The helper only sends a
 * picture when the screen changes, so a still screen sent one picture that
 * was never shown and never acknowledged.
 *
 * This rewrites the header to say what is true of the stream (it has no
 * reordered pictures): show each picture at once. Only the header changes;
 * no picture data is touched.
 */

class BitReader {
  private pos = 0;
  constructor(private readonly bytes: Uint8Array) {}
  get at(): number {
    return this.pos;
  }
  get left(): number {
    return this.bytes.length * 8 - this.pos;
  }
  u(n: number): number {
    if (n > this.left) throw new Error("short");
    let v = 0;
    for (let i = 0; i < n; i++) {
      const byte = this.bytes[this.pos >> 3];
      v = v * 2 + ((byte >> (7 - (this.pos & 7))) & 1);
      this.pos++;
    }
    return v;
  }
  ue(): number {
    let zeros = 0;
    while (this.u(1) === 0) {
      if (++zeros > 31) throw new Error("ue");
    }
    return 2 ** zeros - 1 + (zeros ? this.u(zeros) : 0);
  }
  se(): number {
    const k = this.ue();
    return k & 1 ? (k + 1) / 2 : -(k / 2);
  }
}

class BitWriter {
  private bits: number[] = [];
  u(n: number, v: number): void {
    for (let i = n - 1; i >= 0; i--) this.bits.push(Math.floor(v / 2 ** i) & 1);
  }
  ue(v: number): void {
    const n = v + 1;
    const len = Math.floor(Math.log2(n)) + 1;
    this.u(len - 1, 0);
    this.u(len, n);
  }
  /** Copies bits [from, to) of a byte array */
  copy(bytes: Uint8Array, from: number, to: number): void {
    for (let p = from; p < to; p++)
      this.bits.push((bytes[p >> 3] >> (7 - (p & 7))) & 1);
  }
  /** The bytes, closed with the stop bit and zero padding */
  finish(): Uint8Array {
    const bits = [...this.bits, 1];
    while (bits.length % 8) bits.push(0);
    const out = new Uint8Array(bits.length / 8);
    for (let i = 0; i < bits.length; i++)
      if (bits[i]) out[i >> 3] |= 0x80 >> (i & 7);
    return out;
  }
}

/** A NAL unit's bytes without the 0x03 bytes that guard its start codes */
function unescape(nal: Uint8Array): Uint8Array {
  const out: number[] = [];
  let zeros = 0;
  for (const b of nal) {
    if (zeros >= 2 && b === 3) {
      zeros = 0;
      continue;
    }
    out.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return Uint8Array.from(out);
}

/** Puts the guard bytes back */
function escape(raw: Uint8Array): Uint8Array {
  const out: number[] = [];
  let zeros = 0;
  for (const b of raw) {
    if (zeros >= 2 && b <= 3) {
      out.push(3);
      zeros = 0;
    }
    out.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return Uint8Array.from(out);
}

function skipHrd(r: BitReader): void {
  const count = r.ue() + 1;
  if (count > 32) throw new Error("hrd");
  r.u(8);
  for (let i = 0; i < count; i++) {
    r.ue();
    r.ue();
    r.u(1);
  }
  r.u(20);
}

/** The profiles whose header has no extra colour fields to walk through */
const PLAIN_PROFILES = new Set([66, 77, 88]);

/**
 * An SPS NAL unit (with its header byte) rewritten to say "no reordering:
 * show each picture at once". Null when it already says so, or when it
 * isn't a header this can read (it is then sent on as it came).
 */
export function spsShowAtOnce(sps: Uint8Array): Uint8Array | null {
  if (sps.length < 5 || sps.length > 256 || (sps[0] & 0x1f) !== 7) return null;
  const raw = unescape(sps);
  if (!PLAIN_PROFILES.has(raw[1])) return null;
  try {
    const body = raw.subarray(4);
    const r = new BitReader(body);
    r.ue(); // seq_parameter_set_id
    r.ue(); // log2_max_frame_num
    const pocType = r.ue();
    if (pocType === 0) r.ue();
    else if (pocType === 1) {
      r.u(1);
      r.se();
      r.se();
      const n = r.ue();
      if (n > 255) return null;
      for (let i = 0; i < n; i++) r.se();
    } else if (pocType !== 2) return null;
    const refs = r.ue();
    if (refs > 16) return null;
    r.u(1); // gaps_in_frame_num_value_allowed_flag
    r.ue(); // width
    r.ue(); // height
    if (r.u(1) === 0) r.u(1); // frame_mbs_only, mb_adaptive
    r.u(1); // direct_8x8_inference_flag
    if (r.u(1) === 1) {
      r.ue();
      r.ue();
      r.ue();
      r.ue();
    }
    const vuiAt = r.at;
    const hasVui = r.u(1) === 1;
    const w = new BitWriter();
    w.copy(body, 0, vuiAt);
    w.u(1, 1); // vui_parameters_present_flag
    if (hasVui) {
      const from = r.at;
      if (r.u(1) === 1 && r.u(8) === 255) r.u(32); // aspect ratio
      if (r.u(1) === 1) r.u(1); // overscan
      if (r.u(1) === 1) {
        r.u(4); // video_format, full range
        if (r.u(1) === 1) r.u(24); // colour description
      }
      if (r.u(1) === 1) {
        r.ue();
        r.ue();
      }
      if (r.u(1) === 1) {
        r.u(32);
        r.u(32);
        r.u(1);
      }
      const nalHrd = r.u(1) === 1;
      if (nalHrd) skipHrd(r);
      const vclHrd = r.u(1) === 1;
      if (vclHrd) skipHrd(r);
      if (nalHrd || vclHrd) r.u(1); // low_delay_hrd_flag
      r.u(1); // pic_struct_present_flag
      const restrictAt = r.at;
      if (r.u(1) === 1) {
        r.u(1);
        r.ue();
        r.ue();
        r.ue();
        r.ue();
        if (r.ue() === 0) return null; // already says so
      }
      w.copy(body, from, restrictAt);
    } else {
      // No VUI: an empty one, down to the restriction that follows
      w.u(8, 0);
    }
    w.u(1, 1); // bitstream_restriction_flag
    w.u(1, 1); // motion_vectors_over_pic_boundaries_flag
    w.ue(2); // max_bytes_per_pic_denom (the default)
    w.ue(1); // max_bits_per_mb_denom (the default)
    w.ue(16); // log2_max_mv_length_horizontal (the default)
    w.ue(16); // log2_max_mv_length_vertical (the default)
    w.ue(0); // max_num_reorder_frames: none
    w.ue(Math.max(1, refs)); // max_dec_frame_buffering
    const tail = w.finish();
    const out = new Uint8Array(4 + tail.length);
    out.set(raw.subarray(0, 4));
    out.set(tail, 4);
    return escape(out);
  } catch {
    return null;
  }
}

/** Where each NAL unit sits in Annex B data: start code and payload */
function nalSpans(data: Uint8Array): { code: number; from: number }[] {
  const out: { code: number; from: number }[] = [];
  for (let i = 0; i + 3 <= data.length; i++) {
    if (data[i] !== 0 || data[i + 1] !== 0) continue;
    if (data[i + 2] === 1) {
      out.push({ code: i, from: i + 3 });
      i += 2;
    } else if (data[i + 2] === 0 && data[i + 3] === 1) {
      out.push({ code: i, from: i + 4 });
      i += 3;
    }
  }
  return out;
}

/**
 * A key picture's Annex B data with its stream header rewritten by
 * spsShowAtOnce. The same array comes back when there is nothing to change.
 */
export function keyShowAtOnce(data: Uint8Array): Uint8Array {
  const spans = nalSpans(data);
  for (let k = 0; k < spans.length; k++) {
    const { from } = spans[k];
    if (from >= data.length || (data[from] & 0x1f) !== 7) continue;
    const to = k + 1 < spans.length ? spans[k + 1].code : data.length;
    const next = spsShowAtOnce(data.subarray(from, to));
    if (!next) return data;
    const out = new Uint8Array(data.length - (to - from) + next.length);
    out.set(data.subarray(0, from));
    out.set(next, from);
    out.set(data.subarray(to), from + next.length);
    return out;
  }
  return data;
}
