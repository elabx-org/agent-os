import { NextRequest, NextResponse } from "next/server";
import { setPresence } from "@/lib/push/config";
import { hasAgentMarkers } from "@/lib/agent-actions";
import { isUserPageRequest } from "@/lib/user-proof";

// POST /api/push/presence - { sessionId, visible }: what the app is showing,
// so a session you are looking at doesn't also buzz your phone. Only the
// user's own page counts (hooks/usePresence.ts sends the proof cookie): a
// session claiming to be watched would silence its own notifications.
// Anything else is refused, which can only mean a notification too many;
// a page whose cookie went stale gets no_proof and re-proves (fetchAsUser)
export async function POST(request: NextRequest) {
  if (!isUserPageRequest(request)) {
    return NextResponse.json(
      {
        error: "user_only",
        reason: hasAgentMarkers(request) ? "agent_origin" : "no_proof",
      },
      { status: 403 }
    );
  }
  const text = await request.text();
  let body: { clientId?: unknown; sessionId?: unknown; visible?: unknown } = {};
  try {
    body = JSON.parse(text);
  } catch {}
  if (typeof body.clientId !== "string" || body.clientId.length > 64) {
    return NextResponse.json({ error: "clientId required" }, { status: 400 });
  }
  setPresence(
    body.clientId,
    typeof body.sessionId === "string" ? body.sessionId : null,
    body.visible === true
  );
  return NextResponse.json({ ok: true });
}
