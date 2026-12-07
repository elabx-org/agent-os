/**
 * Short clips of the simulator the owner recorded on their page (Record,
 * then Stop): the page records the picture it already shows and sends the
 * finished clip here, to the server that serves the page; nothing new
 * crosses the link to a Mac. Kept in ${AGENT_OS_HOME}/sim/clips (0700,
 * each file 0600) with a small list beside them, the newest CLIPS_KEPT
 * only. Every limit is checked here again: the page is not trusted with it.
 * Server only; the rules are pure.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CLIP_BYTES_MAX, CLIP_MS_MAX } from "./clip-limits";
import { UDID_RE } from "./protocol";

export { CLIP_BYTES_MAX, CLIP_MS_MAX };

/** Clips kept; the oldest go first */
export const CLIPS_KEPT = 12;
export const CLIP_ID = /^clip_[0-9a-f]{16}$/;
const NAME_MAX = 120;
const LIST_FILE = "clips.json";

export const CLIP_TYPES = {
  "video/webm": "webm",
  "video/mp4": "mp4",
} as const;
export type ClipType = keyof typeof CLIP_TYPES;

export const CLIP_TEXT = {
  tooBig: "That clip is too big to keep. Record a shorter one.",
  tooLong: "A clip can be a minute at most.",
  notVideo: "That isn't a clip AgentOS can keep.",
  gone: "That clip is gone.",
};

export interface ClipMeta {
  /** The simulator's name ("iPhone Air") */
  device: string;
  /** The machine it runs on, as the page named it */
  machine: string;
  udid: string | null;
  ms: number;
}

export interface ClipRecord extends ClipMeta {
  id: string;
  at: number;
  bytes: number;
  type: ClipType;
}

/** A Content-Type to a kept clip's type; null when it isn't one */
export function clipType(contentType: string | null): ClipType | null {
  const base = (contentType ?? "").split(";")[0].trim().toLowerCase();
  return base in CLIP_TYPES ? (base as ClipType) : null;
}

/** The bytes start as that kind of video does (WebM's EBML, MP4's ftyp) */
export function looksLikeClip(data: Uint8Array, type: ClipType): boolean {
  if (type === "video/webm")
    return (
      data.length >= 4 &&
      data[0] === 0x1a &&
      data[1] === 0x45 &&
      data[2] === 0xdf &&
      data[3] === 0xa3
    );
  return (
    data.length >= 8 &&
    String.fromCharCode(data[4], data[5], data[6], data[7]) === "ftyp"
  );
}

const cleanName = (v: string | null, fallback: string) => {
  const s = (v ?? "")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NAME_MAX);
  return s || fallback;
};

/** The clip's facts from the page's query, checked; null when off */
export function cleanClipMeta(q: URLSearchParams): ClipMeta | null {
  const msText = q.get("ms") ?? "";
  if (!/^\d{1,6}$/.test(msText)) return null;
  const ms = Number(msText);
  // A recorder's own clock runs a little over: a second's grace
  if (ms < 1 || ms > CLIP_MS_MAX + 1000) return null;
  const udid = q.get("udid");
  if (udid !== null && !UDID_RE.test(udid)) return null;
  return {
    device: cleanName(q.get("device"), "Simulator"),
    machine: cleanName(q.get("machine"), ""),
    udid,
    ms: Math.min(ms, CLIP_MS_MAX),
  };
}

/** A list entry as the file holds it, checked; null when off */
export function parseClipRecord(v: unknown): ClipRecord | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string" || !CLIP_ID.test(o.id)) return null;
  if (typeof o.type !== "string" || !(o.type in CLIP_TYPES)) return null;
  const int = (x: unknown, max: number) =>
    typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= max;
  if (!int(o.at, Number.MAX_SAFE_INTEGER)) return null;
  if (!int(o.bytes, CLIP_BYTES_MAX) || !int(o.ms, CLIP_MS_MAX)) return null;
  if (typeof o.device !== "string" || typeof o.machine !== "string")
    return null;
  if (o.udid !== null && (typeof o.udid !== "string" || !UDID_RE.test(o.udid)))
    return null;
  return {
    id: o.id,
    at: o.at as number,
    bytes: o.bytes as number,
    ms: o.ms as number,
    type: o.type as ClipType,
    device: o.device.slice(0, NAME_MAX),
    machine: o.machine.slice(0, NAME_MAX),
    udid: o.udid as string | null,
  };
}

/** Newest first, at most CLIPS_KEPT: what stays, and what goes */
export function keepClips(list: readonly ClipRecord[]): {
  kept: ClipRecord[];
  dropped: ClipRecord[];
} {
  const sorted = [...list].sort((a, b) => b.at - a.at);
  return {
    kept: sorted.slice(0, CLIPS_KEPT),
    dropped: sorted.slice(CLIPS_KEPT),
  };
}

/** "iPhone Air clip 2026-12-07 at 14.22.05.webm", ASCII only */
export function clipFileName(r: ClipRecord): string {
  const at = new Date(r.at);
  const p = (n: number) => String(n).padStart(2, "0");
  const name =
    r.device
      .normalize("NFKD")
      .replace(/[^\x20-\x7e]/g, "")
      .replace(/["\\/:*?<>|;]/g, "")
      .trim()
      .slice(0, 60) || "Simulator";
  return `${name} clip ${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())} at ${p(at.getHours())}.${p(at.getMinutes())}.${p(at.getSeconds())}.${CLIP_TYPES[r.type]}`;
}

/** The clips folder: made 0700 on first use */
export class ClipStore {
  constructor(private readonly dir: string) {}

  private ensure() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(this.dir, 0o700);
    } catch {
      // best effort
    }
  }

  private fileOf(r: Pick<ClipRecord, "id" | "type">) {
    return path.join(this.dir, `${r.id}.${CLIP_TYPES[r.type]}`);
  }

  list(): ClipRecord[] {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(this.dir, LIST_FILE), "utf8"));
    } catch {
      return [];
    }
    if (!Array.isArray(raw)) return [];
    const out: ClipRecord[] = [];
    for (const v of raw.slice(0, CLIPS_KEPT * 2)) {
      const r = parseClipRecord(v);
      if (r && !out.some((x) => x.id === r.id)) out.push(r);
    }
    return keepClips(out).kept;
  }

  private write(list: ClipRecord[]) {
    const f = path.join(this.dir, LIST_FILE);
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list), { mode: 0o600 });
    fs.renameSync(tmp, f);
  }

  add(
    data: Uint8Array,
    type: ClipType,
    meta: ClipMeta,
    now: number,
    rand: Buffer = randomBytes(8)
  ): ClipRecord {
    if (data.length === 0 || data.length > CLIP_BYTES_MAX)
      throw new Error("clip size");
    this.ensure();
    const rec: ClipRecord = {
      id: `clip_${rand.toString("hex").slice(0, 16)}`,
      at: now,
      bytes: data.length,
      type,
      ...meta,
    };
    fs.writeFileSync(this.fileOf(rec), data, { mode: 0o600 });
    const { kept, dropped } = keepClips([rec, ...this.list()]);
    this.write(kept);
    for (const d of dropped) fs.rmSync(this.fileOf(d), { force: true });
    return rec;
  }

  get(id: string): { rec: ClipRecord; data: Buffer } | null {
    if (!CLIP_ID.test(id)) return null;
    const rec = this.list().find((r) => r.id === id);
    if (!rec) return null;
    try {
      return { rec, data: fs.readFileSync(this.fileOf(rec)) };
    } catch {
      return null;
    }
  }

  remove(id: string): boolean {
    if (!CLIP_ID.test(id)) return false;
    const list = this.list();
    const rec = list.find((r) => r.id === id);
    if (!rec) return false;
    this.write(list.filter((r) => r.id !== id));
    fs.rmSync(this.fileOf(rec), { force: true });
    return true;
  }
}

/**
 * The body, read up to max bytes; null when it is bigger (a declared
 * length over it is refused before anything is read)
 */
export async function readClipBytes(
  request: Request,
  max = CLIP_BYTES_MAX
): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  const body = request.body;
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
