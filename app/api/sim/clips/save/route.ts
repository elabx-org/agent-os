import { NextResponse } from "next/server";
import {
  CLIP_TEXT,
  cleanClipMeta,
  clipFileName,
  clipType,
  looksLikeClip,
  readClipBytes,
} from "@/lib/sim/clips";
import { clipStore, clipsGuard } from "@/lib/sim/clips-http";
import { json, refused } from "@/lib/sim/http";

export const dynamic = "force-dynamic";

// POST /api/sim/clips/save?device=&machine=&udid=&ms= with the clip as the
// body (video/webm or video/mp4) - keeps a clip the owner recorded of the
// simulator on their page: a minute and 24 MB at most, the newest 12 kept.
// The owner's page only; 404 while Labs' iOS Simulator is off
export async function POST(request: Request): Promise<NextResponse> {
  const no = clipsGuard(request);
  if (no) return no;
  const type = clipType(request.headers.get("content-type"));
  if (!type) return refused("bad_request", 415, CLIP_TEXT.notVideo);
  const meta = cleanClipMeta(new URL(request.url).searchParams);
  if (!meta) return refused("bad_request", 400, CLIP_TEXT.tooLong);
  let data: Uint8Array | null;
  try {
    data = await readClipBytes(request);
  } catch {
    return refused("bad_request", 400);
  }
  if (!data) return refused("bad_request", 413, CLIP_TEXT.tooBig);
  if (!looksLikeClip(data, type))
    return refused("bad_request", 415, CLIP_TEXT.notVideo);
  const rec = clipStore().add(data, type, meta, Date.now());
  return json({ clip: { ...rec, name: clipFileName(rec) } });
}
