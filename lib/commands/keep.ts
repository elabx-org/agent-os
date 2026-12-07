/**
 * Kept files of a command run: a few files or folders inside its copy of
 * the code that the machine that ran it sets aside when it ends, however it
 * ends, and keeps for 14 days for the user to download through the hub.
 * Client-safe and pure: the limits, the keep list's checks, the names a
 * download gets, the machine's report as the hub takes it, and the view the
 * page and a chat get (names, sizes and why not; never contents or hashes).
 */

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;

export const KEEP_MAX_PATHS = 5;
/**
 * Kept items one run may have: what a run asks to keep is at most
 * KEEP_MAX_PATHS; only a pipeline's screenshots step, which AgentOS itself
 * names, keeps more (one PNG per shot, lib/pipelines/sim-steps.ts)
 */
export const KEPT_ITEMS_MAX = 10;
export const KEEP_PATH_MAX = 300;
/** One file, or one folder packed */
export const KEEP_ITEM_MAX = 2 * GiB;
/** All of one run's kept files */
export const KEEP_RUN_MAX = 4 * GiB;
/** All kept files on one machine */
export const KEEP_MACHINE_MAX = 10 * GiB;
/** Entries one kept folder may hold */
export const KEEP_FILES_MAX = 20_000;
/** How deep a kept folder's folders may go */
export const KEEP_DEPTH_MAX = 64;
export const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Packing one folder may take this long */
export const KEEP_PACK_MS = 10 * 60 * 1000;
/** One range of a download over the link */
export const KEEP_CHUNK = MiB;

/** Why a file or folder wasn't kept */
export const KEEP_WHY = [
  "missing",
  "link",
  "hardlink",
  "not_file",
  "too_big",
  "too_many",
  "too_deep",
  "run_full",
  "machine_full",
  "disk",
  "failed",
  "slow",
  "never_ran",
] as const;
export type KeepWhy = (typeof KEEP_WHY)[number];

export const KEPT_STATES = [
  "pending",
  "done",
  "none",
  "removed",
  "failed",
] as const;
/** What a machine says of a run's kept files */
export type KeptReportState = (typeof KEPT_STATES)[number];
/** The same as the page sees it: the hub adds what only it can tell */
export type KeptState = KeptReportState | "unsupported" | "expired";

export const KEEP_ERRORS = {
  count: `Name at most ${KEEP_MAX_PATHS} files or folders to keep.`,
  path: "Each file or folder to keep is a path inside the code, such as build/App.app.",
  git: "Its git data can't be kept.",
} as const;

export type KeepCheck =
  | { ok: true; paths: string[] }
  | { ok: false; error: string };

// eslint-disable-next-line no-control-regex
const BAD = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩\\]/;
const GLOB = /[*?[\]{}]/;

/** One path to keep, as it will be looked for; null when it can't be one */
function cleanOne(value: unknown): string | null | "git" {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > KEEP_PATH_MAX) return null;
  if (BAD.test(text) || GLOB.test(text)) return null;
  if (text.startsWith("/") || text.startsWith("~")) return null;
  const parts = text.split("/").filter((p) => p !== "" && p !== ".");
  if (parts.length === 0) return null;
  if (parts.some((p) => p === "..")) return null;
  if (parts.some((p) => p === ".git")) return "git";
  return parts.join("/");
}

/**
 * The keep list as asked: at most 5 paths inside the code, each checked.
 * `max`: KEPT_ITEMS_MAX for a screenshots step's own list
 */
export function cleanKeepList(
  value: unknown,
  max: number = KEEP_MAX_PATHS
): KeepCheck {
  if (value === undefined || value === null) return { ok: true, paths: [] };
  if (!Array.isArray(value)) return { ok: false, error: KEEP_ERRORS.path };
  if (value.length > Math.min(max, KEPT_ITEMS_MAX)) {
    return { ok: false, error: KEEP_ERRORS.count };
  }
  const paths: string[] = [];
  for (const item of value) {
    const clean = cleanOne(item);
    if (clean === "git") return { ok: false, error: KEEP_ERRORS.git };
    if (clean === null) return { ok: false, error: KEEP_ERRORS.path };
    if (!paths.includes(clean)) paths.push(clean);
  }
  return { ok: true, paths };
}

/** The form's text: one path per line, blank lines left out */
export function keepFromText(text: string): KeepCheck {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return cleanKeepList(lines);
}

/** A stored keep list (machine_jobs.keep); [] when none or unreadable */
export function parseKeep(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const check = cleanKeepList(JSON.parse(raw), KEPT_ITEMS_MAX);
    return check.ok ? check.paths : [];
  } catch {
    return [];
  }
}

/**
 * The name a kept file is downloaded as: the path's last part (".tar.gz"
 * after a folder's), with anything but plain characters made "_"
 */
export function keptName(keepPath: string, folder: boolean, n = 0): string {
  const last = keepPath.split("/").filter(Boolean).pop() ?? "";
  let name = last.replace(/[^A-Za-z0-9._ ()+,@-]/g, "_");
  if (name.startsWith(".")) name = `_${name.slice(1)}`;
  if (folder) name = `${name}.tar.gz`;
  if (name.length > 120) {
    const ext = folder ? ".tar.gz" : "";
    name = `${name.slice(0, 120 - ext.length)}${ext}`;
  }
  return name.replace(/^[_.]*$/, "") ? name : `kept-${n}`;
}

/** A kept picture shown on the page and a chat's run card: at most this big */
export const KEPT_PICTURE_MAX = 16 * MiB;
const PICTURE_NAME = /\.(png|jpe?g|gif|webp)$/i;

/**
 * A kept file shown as a picture: a screenshots step's PNG, or any kept
 * file named as a PNG, JPEG, GIF or WebP (a simulator screenshot a command
 * kept). The hub still reads its first bytes before it serves it
 */
export const isKeptPicture = (item: {
  kind: "file" | "folder";
  path: string;
  size: number;
}) =>
  item.kind === "file" &&
  PICTURE_NAME.test(item.path) &&
  item.size > 0 &&
  item.size <= KEPT_PICTURE_MAX;

/** One kept file or folder, as the machine that made it says */
export interface KeptFile {
  n: number;
  path: string;
  kind: "file" | "folder";
  size: number;
  sha256: string;
  /** It was still changing when it was kept */
  changed?: boolean;
  /** Linked or special files left out of a folder */
  leftOut?: number;
}

/** One that wasn't kept, and why */
export interface KeptMiss {
  path: string;
  why: KeepWhy;
}

export type KeptItem = KeptFile | KeptMiss;
export const isKeptFile = (item: KeptItem): item is KeptFile => "n" in item;

/** A machine's report on what it kept (in its command report) */
export interface KeptReport {
  state: KeptReportState;
  items: KeptItem[];
  /** When the machine removes them, on its own clock */
  expiresAt: number | null;
}

/** What the hub stores of it (machine_jobs.kept on the 'sent' row) */
export interface KeptRecord {
  state: KeptReportState | "unsupported";
  items: KeptItem[];
  expiresAt: number | null;
  /** failed: why ('no_answer', 'slow') */
  why?: string;
}

const SHA = /^[0-9a-f]{64}$/;
const SIZE_MAX = 2 ** 40;

const isSize = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v < SIZE_MAX;

/**
 * A machine's word on what it kept, field by field: only paths the hub
 * asked for, each kept at most once, numbers in bounds; null when it isn't
 * one
 */
export function cleanKeptReport(
  value: unknown,
  asked: readonly string[],
  now = Date.now()
): KeptReport | null {
  const v = value as Partial<KeptReport> | null;
  if (!v || typeof v !== "object") return null;
  if (!KEPT_STATES.includes(v.state as KeptReportState)) return null;
  const items: KeptItem[] = [];
  const seenN = new Set<number>();
  const seenPath = new Set<string>();
  const list = Array.isArray(v.items) ? v.items.slice(0, KEPT_ITEMS_MAX) : [];
  for (const raw of list) {
    const item = raw as Partial<KeptFile & KeptMiss> | null;
    if (!item || typeof item !== "object") continue;
    if (typeof item.path !== "string" || !asked.includes(item.path)) continue;
    if (seenPath.has(item.path)) continue;
    if (item.n !== undefined) {
      const n = item.n;
      if (
        typeof n !== "number" ||
        !Number.isInteger(n) ||
        n < 0 ||
        // Its place in what was asked
        n >= Math.min(asked.length, KEPT_ITEMS_MAX) ||
        seenN.has(n)
      )
        continue;
      if (item.kind !== "file" && item.kind !== "folder") continue;
      if (!isSize(item.size) || item.size > KEEP_ITEM_MAX) continue;
      if (typeof item.sha256 !== "string" || !SHA.test(item.sha256)) continue;
      seenN.add(n);
      seenPath.add(item.path);
      items.push({
        n,
        path: item.path,
        kind: item.kind,
        size: item.size,
        sha256: item.sha256,
        ...(item.changed === true ? { changed: true } : {}),
        ...(isSize(item.leftOut) && item.leftOut > 0
          ? { leftOut: item.leftOut }
          : {}),
      });
    } else if (KEEP_WHY.includes(item.why as KeepWhy)) {
      seenPath.add(item.path);
      items.push({ path: item.path, why: item.why as KeepWhy });
    }
  }
  const at = v.expiresAt;
  return {
    state: v.state as KeptReportState,
    items,
    // Never later than this server would keep them from now: a machine's
    // word can't push the date past what a date can hold
    expiresAt:
      typeof at === "number" && Number.isFinite(at) && at > 0
        ? Math.min(at, now + KEEP_MS + DAY_MS)
        : null,
  };
}

export interface KeptFileView {
  n: number;
  path: string;
  /** The name it downloads as */
  name: string;
  kind: "file" | "folder";
  size: number;
  changed: boolean;
  leftOut: number;
}

/** On a chat's run card: at most this many pictures, then "+N" */
export const CARD_THUMBS = 4;

/** The run card's thumbnails: the first few kept pictures, the rest as a count */
export function cardThumbs<T extends KeptFileView>(
  items: readonly T[]
): { shown: T[]; more: number } {
  const pictures = items.filter(isKeptPicture);
  return {
    shown: pictures.slice(0, CARD_THUMBS),
    more: Math.max(0, pictures.length - CARD_THUMBS),
  };
}

/** What the page and a chat see of a run's kept files */
export interface KeptView {
  /** What was asked to be kept */
  asked: string[];
  state: KeptState;
  items: (KeptFileView | KeptMissView)[];
  expiresAt: number | null;
  machineName: string;
}

/** One not kept, with why in a sentence */
export interface KeptMissView extends KeptMiss {
  text: string;
}

export const isKeptFileView = (
  item: KeptFileView | KeptMissView
): item is KeptFileView => "n" in item;

/** The view from what the hub holds; sha256 stays on the hub */
export function keptView(
  asked: readonly string[],
  record: KeptRecord | null,
  machineName: string,
  now: number
): KeptView {
  const base = {
    asked: [...asked],
    machineName,
    expiresAt: record?.expiresAt ?? null,
  };
  if (asked.length === 0 && (!record || record.state === "none")) {
    return { ...base, state: "none", items: [] };
  }
  if (!record) return { ...base, state: "pending", items: [] };
  const items = record.items.map((item) =>
    isKeptFile(item)
      ? {
          n: item.n,
          path: item.path,
          name: keptName(item.path, item.kind === "folder", item.n),
          kind: item.kind,
          size: item.size,
          changed: item.changed === true,
          leftOut: item.leftOut ?? 0,
        }
      : { path: item.path, why: item.why, text: whyText(item.why, machineName) }
  );
  const expired =
    record.state === "done" &&
    record.expiresAt !== null &&
    now >= record.expiresAt;
  return {
    ...base,
    state: expired ? "expired" : record.state,
    items,
  };
}

/** The kept record as stored on a row; null when none */
export function parseKept(raw: string | null | undefined): KeptRecord | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as KeptRecord;
    return v && typeof v === "object" && typeof v.state === "string"
      ? { ...v, items: Array.isArray(v.items) ? v.items : [] }
      : null;
  } catch {
    return null;
  }
}

/** "48.2 MB", "312 KB", "18 bytes" */
export function sizeText(bytes: number): string {
  if (bytes < 1000) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1000;
  let u = 0;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000;
    u++;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[u]}`;
}

/** Why it wasn't kept, in a sentence */
export function whyText(why: KeepWhy, machineName: string): string {
  switch (why) {
    case "missing":
      return "It wasn't there when the command ended.";
    case "link":
      return "It is a link, and links aren't followed.";
    case "hardlink":
      return "It is linked from elsewhere.";
    case "not_file":
      return "It isn't a file or folder.";
    case "too_big":
      return "It is over 2 GB.";
    case "too_many":
      return "It has more than 20,000 files.";
    case "too_deep":
      return "Its folders go too deep.";
    case "run_full":
      return "This run's files would pass 4 GB.";
    case "machine_full":
      return `${machineName} already keeps 10 GB of files from runs. Remove some to keep more.`;
    case "disk":
      return `${machineName} is low on disk space.`;
    case "failed":
      return "It couldn't be packed.";
    case "slow":
      return "Packing it took over 10 minutes.";
    case "never_ran":
      return "The command never ran.";
  }
}

/** The page's words for a run's kept files as a whole, where there is one sentence to say */
export function keptStateText(view: KeptView, live: boolean): string | null {
  const m = view.machineName;
  switch (view.state) {
    case "none":
      return "Nothing was set aside from this run. To keep files, name them under Keep files when you run a command.";
    case "pending":
      return live
        ? "When it ends, AgentOS keeps these:"
        : "Setting aside the files to keep";
    case "unsupported":
      return `${m} runs an older AgentOS, so nothing was kept. It updates itself within a few minutes of this server.`;
    case "removed":
      return "You removed the files kept from this run.";
    case "expired":
      return "The kept files were removed after 14 days.";
    case "failed":
      return `${m} didn't say what it kept.`;
    case "done":
      return null;
  }
}
