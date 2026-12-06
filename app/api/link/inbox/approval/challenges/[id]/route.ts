import { getDb } from "@/lib/db";
import { answer } from "@/lib/owner-approval/http";
import { macInbox } from "@/lib/owner-approval/mac-inbox";
import { machineKey } from "@/lib/owner-approval/mac-link";
import {
  challengeView,
  readChallenge,
  sweepChallenges,
} from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

// GET /api/link/inbox/approval/challenges/<id>?key=<key id> - one change as
// the iPhone reads it, for a linked Mac whose own added key is `key`. Only
// through the link, 404 with phoneApproval off
export async function GET(request: Request, { params }: Context) {
  const inbox = macInbox(request);
  if (!inbox.ok) return inbox.response;
  const key = new URL(request.url).searchParams.get("key");
  const { id } = await params;
  try {
    const db = getDb();
    if (!machineKey(db, inbox.machine.id, key))
      return answer({ error: "not_approved", reason: "not_this_machine" }, 403);
    sweepChallenges(db, Date.now());
    const stored = readChallenge(db, id);
    if (!stored) return answer({ error: "not_found" }, 404);
    return answer(challengeView(stored));
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't read it" }, 500);
  }
}
