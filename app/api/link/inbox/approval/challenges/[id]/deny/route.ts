import { getDb } from "@/lib/db";
import { answer, smallJson } from "@/lib/owner-approval/http";
import { macAsker, macInbox } from "@/lib/owner-approval/mac-inbox";
import { machineKey } from "@/lib/owner-approval/mac-link";
import { denyChallenge } from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

// POST /api/link/inbox/approval/challenges/<id>/deny { keyId } - a linked
// Mac cancels a change waiting for an approver, as the iPhone's Deny
// (denyChallenge), only while that machine's own key is added. Saying no
// never hands anything out. Only through the link, 404 with phoneApproval off
export async function POST(request: Request, { params }: Context) {
  const inbox = macInbox(request);
  if (!inbox.ok) return inbox.response;
  const { id } = await params;
  const body = await smallJson(request);
  if (!body) return answer({ error: "Send { keyId }" }, 400);
  try {
    const db = getDb();
    if (!machineKey(db, inbox.machine.id, body.keyId))
      return answer({ error: "not_approved", reason: "not_this_machine" }, 403);
    const denied = denyChallenge(db, id, Date.now(), macAsker(inbox.machine));
    return denied
      ? answer({ denied: true })
      : answer({ error: "Nothing waiting with that id" }, 409);
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't cancel it" }, 500);
  }
}
