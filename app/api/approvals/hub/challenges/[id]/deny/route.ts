import { answer, smallJson } from "@/lib/owner-approval/http";
import {
  isRelayChallengeId,
  relay,
  relayGuard,
} from "@/lib/owner-approval/hub-relay";
import { isKeyId } from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

// POST /api/approvals/hub/challenges/<id>/deny { keyId } - this Mac cancels
// a change waiting on the hub. Only on this machine, with the owner's page
// proof
export async function POST(request: Request, { params }: Context) {
  const refused = relayGuard(request, true);
  if (refused) return refused;
  const { id } = await params;
  const body = await smallJson(request);
  if (!isRelayChallengeId(id) || !body || !isKeyId(body.keyId))
    return answer({ error: "Send { keyId }" }, 400);
  return relay("POST", `/challenges/${id}/deny`, { keyId: body.keyId });
}
