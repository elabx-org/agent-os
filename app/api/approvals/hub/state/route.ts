import { relayState } from "@/lib/owner-approval/hub-relay";

export const dynamic = "force-dynamic";

// GET /api/approvals/hub/state?key=<key id> - the AgentOS Mac app asks
// which server it approves for: { mode: "local" } when this machine isn't
// linked; else the hub's name, whether the hub can be asked and has phone
// approval on, and where this Mac's key stands there (lib/owner-approval/
// hub-relay.ts). Only on this machine, with the owner's page proof
export const GET = (request: Request) => relayState(request);
