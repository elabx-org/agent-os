import { browserFailed, browserJson, ownerGuard } from "@/lib/browser/guard";
import { browserHub } from "@/lib/browser/server";
import { CHAT_SESSION_RE } from "@/lib/browser/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

// GET /api/browser/sessions/[id]/screenshot - the live picture of a chat's
// browser for the owner's panel (a fresh one at most every 700 ms). The
// owner's page only; 404 when nothing is open or the Labs flag is off
export async function GET(request: Request, { params }: Params) {
  const guard = ownerGuard(request, "read", "chat");
  if (guard) return guard.refuse;
  const { id } = await params;
  if (!CHAT_SESSION_RE.test(id))
    return browserJson({ error: "not_found" }, 404);
  try {
    const shot = await browserHub().frame(id);
    if (!shot) return browserJson({ error: "not_open" }, 404);
    return new Response(new Uint8Array(shot.bytes), {
      status: 200,
      headers: {
        "Content-Type": shot.mime,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return browserFailed(error);
  }
}
