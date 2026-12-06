import { getDb } from "@/lib/db";
import { answer, smallJson } from "@/lib/owner-approval/http";
import { macInbox } from "@/lib/owner-approval/mac-inbox";
import { requestMacEnrol } from "@/lib/owner-approval/mac-link";
import { rawPoint } from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

// POST /api/link/inbox/approval/enrol { publicKey, deviceName } - a linked
// Mac asks to approve owner changes here. Kept as that machine's one
// request (a new one replaces it) until the owner adds or dismisses it in
// Settings, Phone approval, or 24 hours pass. Nothing is usable until then.
// Only through the link, 404 with phoneApproval off
export async function POST(request: Request) {
  const inbox = macInbox(request, "enrol");
  if (!inbox.ok) return inbox.response;
  const body = await smallJson(request);
  if (!body) return answer({ error: "Send { publicKey, deviceName }" }, 400);
  const point = rawPoint(body.publicKey);
  if (typeof point === "string")
    return answer({ error: "That isn't a P-256 key", reason: point }, 400);
  try {
    const result = requestMacEnrol(getDb(), {
      machineId: inbox.machine.id,
      point,
      deviceName: body.deviceName,
      now: Date.now(),
    });
    if (result.ok)
      return answer(
        {
          state: "pending",
          keyId: result.request.keyId,
          expiresAt: result.request.expiresAt,
        },
        202
      );
    if (result.reason === "added")
      return answer({ state: "added", keyId: result.key.id });
    return answer(
      {
        error:
          result.reason === "removed"
            ? "That key was removed. Make a new one"
            : "That key is already another device's",
        reason: result.reason,
      },
      409
    );
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't keep the request" }, 500);
  }
}
