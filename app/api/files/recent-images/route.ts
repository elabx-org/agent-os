import { NextResponse } from "next/server";
import { recentUploadImages } from "@/lib/private-files";

const MAX = 24;

/**
 * The newest pictures uploaded from the app (agent-os-screenshots), for the
 * image picker's Recent row: a picture sent a while ago is a tap away. Only
 * from upload folders that are this user's own (lib/private-files.ts)
 */
export async function GET(request: Request) {
  const asked = Number(new URL(request.url).searchParams.get("limit"));
  const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, MAX) : 12;
  return NextResponse.json({ images: await recentUploadImages(limit) });
}
