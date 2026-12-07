import { NextRequest, NextResponse } from "next/server";
import { queries, getDb, type Session } from "@/lib/db";
import { doorRefused } from "@/lib/owner-doors-http";
import { findToolImage, toolImageRefusal } from "@/lib/tool-image-read";
import { ENTRY_ID, TOOL_USE_ID } from "@/lib/tool-images";
import { locateTranscript } from "@/lib/transcript-locate";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const fail = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: NO_STORE });

// GET /api/sessions/[id]/tool-image?entry=<uuid>&tool=<tool_use_id>&n=<k>
// A picture a tool gave back (an MCP screenshot, a Read of an image), kept
// in the transcript itself and shown under the tool's line in the chat.
// Whoever may read the chat's transcript may have it (lib/tool-image-read).
// At most 10 MB; only a PNG, JPEG, GIF or WebP by its own bytes
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const url = new URL(request.url);
  const entry = url.searchParams.get("entry") ?? "";
  const tool = url.searchParams.get("tool") ?? "";
  const nText = url.searchParams.get("n") ?? "";
  if (
    !ENTRY_ID.test(entry) ||
    !TOOL_USE_ID.test(tool) ||
    !/^\d{1,3}$/.test(nText)
  ) {
    return fail("Bad request", 400);
  }
  const refusal = toolImageRefusal(request, id);
  if (refusal) return doorRefused(refusal);

  const session = queries.getSession(getDb()).get(id) as Session | undefined;
  const found = session ? await locateTranscript(session) : null;
  if (!found?.file) return fail("Not found", 404);

  const image = await findToolImage(found.file, entry, tool, Number(nText));
  if (image.kind === "missing") return fail("Not found", 404);
  if (image.kind === "too_large") return fail("too_large", 413);
  if (image.kind === "not_image") return fail("not_image", 415);
  return new NextResponse(new Uint8Array(image.bytes), {
    headers: {
      "Content-Type": image.type,
      "Content-Length": String(image.bytes.length),
      // A transcript entry never changes
      "Cache-Control": "private, max-age=86400, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
