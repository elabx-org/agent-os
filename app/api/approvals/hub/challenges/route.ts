import { answer } from "@/lib/owner-approval/http";
import { keyQuery, relay, relayGuard } from "@/lib/owner-approval/hub-relay";

export const dynamic = "force-dynamic";

// GET /api/approvals/hub/challenges?key=<key id> - what waits on the hub
// for this Mac's added key, exactly as the iPhone reads it. Only on this
// machine, with the owner's page proof
export async function GET(request: Request) {
  const refused = relayGuard(request, false);
  if (refused) return refused;
  const key = keyQuery(request);
  if (!key) return answer({ error: "Send ?key=" }, 400);
  return relay("GET", "/challenges" + key, null);
}
