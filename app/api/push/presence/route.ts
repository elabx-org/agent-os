import { NextRequest, NextResponse } from "next/server";
import { setPresence, type PresenceSeen } from "@/lib/push/config";
import { hasAgentMarkers } from "@/lib/agent-actions";
import { isUserPageRequest } from "@/lib/user-proof";
import { getFlag } from "@/lib/flags";
import { stampSeen } from "@/lib/attention/store";
import { ownerReadRefusal } from "@/lib/attention/http";
import { isMarkId, isMarkMachine, SEEN_MAX } from "@/lib/attention/types";

/** The new look's `seen`: valid entries only, at most SEEN_MAX; bad ones are ignored */
function seenList(value: unknown): PresenceSeen[] {
  if (!Array.isArray(value)) return [];
  const out: PresenceSeen[] = [];
  for (const entry of value.slice(0, SEEN_MAX)) {
    const { machine, id } = (entry ?? {}) as Record<string, unknown>;
    if (isMarkMachine(machine) && isMarkId(id)) out.push({ machine, id });
  }
  return out;
}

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
  let body: {
    clientId?: unknown;
    sessionId?: unknown;
    visible?: unknown;
    seen?: unknown;
  } = {};
  try {
    body = JSON.parse(text);
  } catch {}
  if (typeof body.clientId !== "string" || body.clientId.length > 64) {
    return NextResponse.json({ error: "clientId required" }, { status: 400 });
  }
  // The new look also says which sessions are on screen: they and the ones
  // that just left are stamped seen now (lib/attention). Flag off, or not
  // signed in where sign-in is set up (marking read is the owner's): ignored
  const seen =
    Array.isArray(body.seen) &&
    getFlag("newLook") &&
    ownerReadRefusal(request) === null
      ? seenList(body.seen)
      : undefined;
  const before = setPresence(
    body.clientId,
    typeof body.sessionId === "string" ? body.sessionId : null,
    body.visible === true,
    seen
  );
  if (seen) {
    const union = [...seen];
    for (const old of before) {
      if (!union.some((s) => s.machine === old.machine && s.id === old.id))
        union.push(old);
    }
    try {
      stampSeen(union);
    } catch (error) {
      console.error("[attention] seen:", error);
    }
  }
  return NextResponse.json({ ok: true });
}
