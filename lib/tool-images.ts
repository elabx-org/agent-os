/**
 * Pictures a tool call gave back (an MCP screenshot, Claude Code's Read of
 * an image): what the transcript holds of them, as references the chat
 * shows and app/api/sessions/[id]/tool-image serves. The chat's JSON never
 * carries the bytes, only where they are and about how big. Pure and
 * client-safe: the parser, the route and the page share it.
 */

/** The biggest picture the chat shows; a bigger one is a "too large" tile */
export const TOOL_IMAGE_MAX = 10 * 1024 * 1024;

/** Ids as the transcript writes them */
export const ENTRY_ID = /^[0-9a-f-]{36}$/i;
export const TOOL_USE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** One picture of a tool's result, by its place in the transcript */
export interface ToolImage {
  /** The transcript line (uuid) that holds the result */
  entry: string;
  /** The tool call it answers */
  tool: string;
  /** Its place among the result's pictures */
  n: number;
  /** About how many bytes it is, from its base64 */
  bytes: number;
  /** Its size in pixels, when the transcript says */
  w?: number;
  h?: number;
}

export interface ImageData {
  /** The type the transcript claims; never trusted for serving */
  mediaType: string;
  /** base64 */
  data: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * A tool_result part's pictures, in order: its image blocks (Claude Code's
 * {type: "image", source: {type: "base64", …}}, or an MCP block's own
 * {type: "image", data, mimeType}); else, for a Read of an image, the one
 * in the line's toolUseResult
 */
export function resultImages(part: any, meta: any): ImageData[] {
  const out: ImageData[] = [];
  if (Array.isArray(part?.content)) {
    for (const c of part.content) {
      if (!c || typeof c !== "object" || c.type !== "image") continue;
      const source = c.source;
      if (
        source &&
        source.type === "base64" &&
        typeof source.data === "string"
      ) {
        out.push({
          mediaType: String(source.media_type ?? ""),
          data: source.data,
        });
      } else if (typeof c.data === "string") {
        out.push({ mediaType: String(c.mimeType ?? ""), data: c.data });
      }
    }
  }
  if (
    !out.length &&
    meta &&
    typeof meta === "object" &&
    meta.type === "image" &&
    typeof meta.file?.base64 === "string"
  ) {
    out.push({
      mediaType: String(meta.file.type ?? ""),
      data: meta.file.base64,
    });
  }
  return out;
}

/** A Read of an image says its size; the first picture is that image */
function readDims(meta: any): { w: number; h: number } | null {
  const d = meta?.type === "image" ? meta.file?.dimensions : null;
  const w = Number(d?.displayWidth ?? d?.originalWidth);
  const h = Number(d?.displayHeight ?? d?.originalHeight);
  return w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h)
    ? { w, h }
    : null;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The bytes a base64 string holds, without decoding it */
export function base64Bytes(data: string): number {
  const len = data.length;
  if (!len) return 0;
  const pad = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((len * 3) / 4) - pad);
}

/** The references the chat gets for a result's pictures (no bytes) */
export function imageRefs(
  part: unknown,
  meta: unknown,
  entry: string,
  tool: string
): ToolImage[] {
  if (!ENTRY_ID.test(entry) || !TOOL_USE_ID.test(tool)) return [];
  const dims = readDims(meta);
  return resultImages(part, meta).map((img, n) => ({
    entry,
    tool,
    n,
    bytes: base64Bytes(img.data),
    ...(n === 0 && dims ? dims : {}),
  }));
}

export type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

/** What the bytes are, by their first bytes; null when not one of these */
export function sniffImage(bytes: Uint8Array): ImageType | null {
  const at = (i: number, ...want: number[]) =>
    want.every((b, k) => bytes[i + k] === b);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  // "GIF87a" / "GIF89a"
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (at(4, 0x37, 0x61) || at(4, 0x39, 0x61)))
    return "image/gif";
  // "RIFF" … "WEBP"
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50))
    return "image/webp";
  return null;
}

/** Where the page loads a tool's picture from */
export function toolImageUrl(sessionId: string, img: ToolImage): string {
  const q = new URLSearchParams({
    entry: img.entry,
    tool: img.tool,
    n: String(img.n),
  });
  return `/api/sessions/${encodeURIComponent(sessionId)}/tool-image?${q}`;
}

/** "Read", "simulator screenshot" (mcp__agent-os__simulator_screenshot) */
export function toolLabel(name: string): string {
  const m = /^mcp__.+?__(.+)$/.exec(name);
  return m ? m[1].replace(/_/g, " ") : name;
}

/** A thumbnail's shape: the picture's own, kept between tall and wide */
export function thumbAspect(img: Pick<ToolImage, "w" | "h">): number {
  if (!img.w || !img.h) return 4 / 3;
  return Math.min(2, Math.max(0.5, img.w / img.h));
}
