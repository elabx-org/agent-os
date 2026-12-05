import { getDb } from "@/lib/db";
import { approvalsOff } from "@/lib/owner-approval/gate";
import { answer, askerOf, ownerWrite } from "@/lib/owner-approval/http";
import { denyChallenge } from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

// POST /api/approvals/challenges/<id>/deny - the owner cancels a change
// waiting for the phone (or approved and not yet repeated). The owner's
// ordinary proof is enough: saying no never hands anything out. 404 with
// the flag off
export async function POST(request: Request, { params }: Context) {
  const off = approvalsOff();
  if (off) return off;
  const refused = ownerWrite(request);
  if (refused) return refused;
  const { id } = await params;
  try {
    const denied = denyChallenge(getDb(), id, Date.now(), askerOf(request));
    return denied
      ? answer({ denied: true })
      : answer({ error: "Nothing waiting with that id" }, 409);
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't cancel it" }, 500);
  }
}
