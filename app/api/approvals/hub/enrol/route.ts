import { answer, smallJson } from "@/lib/owner-approval/http";
import { relay, relayGuard } from "@/lib/owner-approval/hub-relay";

export const dynamic = "force-dynamic";

// POST /api/approvals/hub/enrol { publicKey, deviceName } - the AgentOS Mac
// app asks the hub to let this Mac approve: kept there as a request until
// the owner adds it in the hub's Settings, Phone approval. Only on this
// machine, with the owner's page proof
export async function POST(request: Request) {
  const refused = relayGuard(request, true);
  if (refused) return refused;
  const body = await smallJson(request);
  if (
    !body ||
    typeof body.publicKey !== "string" ||
    body.publicKey.length > 200
  )
    return answer({ error: "Send { publicKey, deviceName }" }, 400);
  return relay("POST", "/enrol", {
    publicKey: body.publicKey,
    deviceName:
      typeof body.deviceName === "string" ? body.deviceName.slice(0, 200) : "",
  });
}
