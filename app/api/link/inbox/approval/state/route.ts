import { getDb } from "@/lib/db";
import { answer } from "@/lib/owner-approval/http";
import { macInbox } from "@/lib/owner-approval/mac-inbox";
import { macEnrolState } from "@/lib/owner-approval/mac-link";

export const dynamic = "force-dynamic";

// GET /api/link/inbox/approval/state?key=<key id> - a linked Mac asks where
// its approval key stands here: none, pending (asked, waiting for the
// owner), added or removed. Only that machine's own key or request; never
// the keys list. Only through the link, 404 with phoneApproval off
export async function GET(request: Request) {
  const inbox = macInbox(request);
  if (!inbox.ok) return inbox.response;
  const key = new URL(request.url).searchParams.get("key");
  try {
    return answer({
      on: true,
      ...macEnrolState(getDb(), inbox.machine.id, key, Date.now()),
    });
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't read it" }, 500);
  }
}
