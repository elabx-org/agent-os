import { getDb } from "@/lib/db";
import { answer } from "@/lib/owner-approval/http";
import { macInbox } from "@/lib/owner-approval/mac-inbox";
import { machineKey } from "@/lib/owner-approval/mac-link";
import { challengeView, openChallenges } from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

// GET /api/link/inbox/approval/challenges?key=<key id> - what waits for an
// approver, exactly as the iPhone reads it, for a linked Mac whose own
// added key is `key`. Only through the link, 404 with phoneApproval off
export async function GET(request: Request) {
  const inbox = macInbox(request);
  if (!inbox.ok) return inbox.response;
  const key = new URL(request.url).searchParams.get("key");
  try {
    const db = getDb();
    if (!machineKey(db, inbox.machine.id, key))
      return answer({ error: "not_approved", reason: "not_this_machine" }, 403);
    return answer({
      challenges: openChallenges(db, Date.now()).map(challengeView),
    });
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't read what is waiting" }, 500);
  }
}
