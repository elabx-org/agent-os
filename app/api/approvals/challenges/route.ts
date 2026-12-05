import { getDb } from "@/lib/db";
import { approvalsOff } from "@/lib/owner-approval/gate";
import { answer, ownerRead } from "@/lib/owner-approval/http";
import { challengeView, openChallenges } from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

// GET /api/approvals/challenges - phone approval (Labs' phoneApproval):
// the changes waiting for the owner's iPhone, or approved and not yet
// repeated, newest first. The owner's own page. 404 with the flag off
export async function GET(request: Request) {
  const off = approvalsOff();
  if (off) return off;
  const refused = ownerRead(request);
  if (refused) return refused;
  try {
    return answer({
      challenges: openChallenges(getDb(), Date.now()).map(challengeView),
    });
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't read what is waiting" }, 500);
  }
}
