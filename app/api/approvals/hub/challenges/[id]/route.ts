import { answer } from "@/lib/owner-approval/http";
import {
  isRelayChallengeId,
  keyQuery,
  relay,
  relayGuard,
} from "@/lib/owner-approval/hub-relay";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

// GET /api/approvals/hub/challenges/<id>?key=<key id> - one change on the
// hub, read again before this Mac signs it. Only on this machine, with the
// owner's page proof
export async function GET(request: Request, { params }: Context) {
  const refused = relayGuard(request, false);
  if (refused) return refused;
  const { id } = await params;
  const key = keyQuery(request);
  if (!isRelayChallengeId(id) || !key)
    return answer({ error: "not_found" }, 404);
  return relay("GET", `/challenges/${id}${key}`, null);
}
