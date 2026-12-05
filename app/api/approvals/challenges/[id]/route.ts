import { getDb } from "@/lib/db";
import { approvalsOff } from "@/lib/owner-approval/gate";
import { answer, phoneCaller } from "@/lib/owner-approval/http";
import {
  challengeView,
  readChallenge,
  sweepChallenges,
} from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

// GET /api/approvals/challenges/<id> - one challenge as the iPhone signs
// it: every signed field, the exact bytes (base64), the two words and its
// status. The phone renders the change from its own templates. Signed in
// when sign-in is set up; never a chat or the link. 404 with the flag off
export async function GET(request: Request, { params }: Context) {
  const off = approvalsOff();
  if (off) return off;
  const refused = phoneCaller(request);
  if (refused) return refused;
  const { id } = await params;
  try {
    const db = getDb();
    sweepChallenges(db, Date.now());
    const stored = readChallenge(db, id);
    if (!stored) return answer({ error: "not_found" }, 404);
    return answer(challengeView(stored));
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't read it" }, 500);
  }
}
