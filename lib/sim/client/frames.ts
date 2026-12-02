/**
 * The pictures as the page receives them (the helper's frames from the type
 * byte on, lib/sim/protocol.ts viewerVideo and viewerVideoConfig), which
 * decode path this browser takes, and the ack book that keeps exactly one
 * ack per picture. Pure, so the tests drive it.
 */
import type { VideoConfig } from "../types";
import {
  SIM_T_H264,
  SIM_T_JPEG,
  SIM_T_VIDEO_CONFIG,
  decodeJson,
  decodeVideo,
  parseVideoConfig,
  parseViewerBinary,
} from "../wire";
import type { SimCodec } from "../protocol";

export type Picture =
  | { kind: "config"; config: VideoConfig }
  | {
      kind: "h264" | "jpeg";
      seq: number;
      key: boolean;
      captureUs: number;
      width: number;
      height: number;
      data: Uint8Array;
    };

/** A binary message from the machine, or null when it isn't a picture */
export function parsePicture(bytes: Uint8Array): Picture | null {
  const f = parseViewerBinary(bytes);
  if (!f) return null;
  if (f.type === SIM_T_VIDEO_CONFIG) {
    const config = parseVideoConfig(decodeJson(f));
    return config ? { kind: "config", config } : null;
  }
  if (f.type !== SIM_T_H264 && f.type !== SIM_T_JPEG) return null;
  const v = decodeVideo(f);
  if (!v || v.seq < 1) return null;
  return {
    kind: v.stream,
    seq: v.seq,
    key: v.key,
    captureUs: v.captureUs,
    width: v.width,
    height: v.height,
    data: v.data,
  };
}

/** What the page tells the machine it can show */
export interface DecodePath {
  codecs: SimCodec[];
  /** 0: the full size decodes; else the longest side that did */
  h264Max: number;
}

/** The half-size and full-size probes (the helper's Baseline at 4.0, 5.1) */
export const PROBE_HALF = {
  codec: "avc1.42c028",
  codedWidth: 630,
  codedHeight: 1368,
  optimizeForLatency: true,
};
export const PROBE_FULL = {
  codec: "avc1.42c033",
  codedWidth: 1260,
  codedHeight: 2736,
  optimizeForLatency: true,
};

interface DecoderLike {
  isConfigSupported(c: unknown): Promise<{ supported?: boolean }>;
}

/**
 * H.264 only in a secure context with a VideoDecoder that takes the
 * half-size picture; the full size when it takes that too. Else JPEG.
 */
export async function chooseDecodePath(env: {
  secure: boolean;
  decoder: DecoderLike | undefined;
  jpegOnly: boolean;
}): Promise<DecodePath> {
  const jpeg: DecodePath = { codecs: ["jpeg"], h264Max: 0 };
  if (env.jpegOnly || !env.secure || !env.decoder) return jpeg;
  const ok = async (c: unknown) => {
    try {
      return !!(await env.decoder!.isConfigSupported(c)).supported;
    } catch {
      return false;
    }
  };
  if (!(await ok(PROBE_HALF))) return jpeg;
  return {
    codecs: ["h264", "jpeg"],
    h264Max: (await ok(PROBE_FULL)) ? 0 : 1368,
  };
}

/**
 * Exactly one ack per picture received: when it is drawn, or when it is
 * dropped (a newer one came first, the decoder threw it away, or it waited
 * for a key). An ack never goes before the decoder has finished with it.
 */
export class AckBook {
  private started = new Map<number, number>();

  /** A picture went to the decoder */
  begin(seq: number, now: number) {
    this.started.set(seq, now);
  }

  get pending(): number {
    return this.started.size;
  }

  /** It is done (drawn or dropped): the ms it took, or null if unknown */
  finish(seq: number, now: number): number | null {
    const at = this.started.get(seq);
    if (at === undefined) return null;
    this.started.delete(seq);
    return Math.min(10000, Math.max(0, now - at));
  }

  /** The decoder was reset: every picture in it is done */
  drain(now: number): { seq: number; ms: number }[] {
    const out = [...this.started].map(([seq, at]) => ({
      seq,
      ms: Math.min(10000, Math.max(0, now - at)),
    }));
    this.started.clear();
    return out;
  }
}

/** Decoder errors that switch this page to JPEG: three in ten seconds */
export class ErrorWindow {
  private times: number[] = [];
  constructor(
    private readonly most = 3,
    private readonly spanMs = 10_000
  ) {}
  /** Count one; true when that makes too many */
  add(now: number): boolean {
    this.times = this.times.filter((t) => now - t < this.spanMs);
    this.times.push(now);
    return this.times.length >= this.most;
  }
}
