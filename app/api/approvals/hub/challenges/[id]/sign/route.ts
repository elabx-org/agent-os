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

// POST /api/approvals/hub/challenges/<id>/sign { keyId, signature } - this
// Mac's signature, made in the Mac app after presence, carried to the hub,
// which checks it as the iPhone's. Only on this machine, with the owner's
// page proof
export async function POST(request: Request, { params }: Context) {
  const refused = relayGuard(request, true);
  if (refused) return refused;
  const { id } = await params;
  const body = await smallJson(request);
  if (
    !isRelayChallengeId(id) ||
    !body ||
    !isKeyId(body.keyId) ||
    typeof body.signature !== "string" ||
    body.signature.length > 200
  )
    return answer({ error: "Send { keyId, signature }" }, 400);
  return relay("POST", `/challenges/${id}/sign`, {
    keyId: body.keyId,
    signature: body.signature,
  });
}
