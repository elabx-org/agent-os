import { getDb } from "@/lib/db";
import { approvalsOff } from "@/lib/owner-approval/gate";
import { answer, askerOf, ownerWrite } from "@/lib/owner-approval/http";
import { cancelReset, resetView } from "@/lib/owner-approval/reset";

export const dynamic = "force-dynamic";

// POST /api/approvals/reset/cancel - cancels the lost-phone reset waiting
// to complete. The owner's ordinary proof from any signed-in device:
// cancelling never hands anything out. Never a chat or a linked machine.
// 404 with Labs' phoneApproval off
export async function POST(request: Request) {
  const off = approvalsOff();
  if (off) return off;
  const refused = ownerWrite(request);
  if (refused) return refused;
  try {
    const now = Date.now();
    const cancelled = cancelReset(getDb(), { now, asker: askerOf(request) });
    return cancelled
      ? answer({ cancelled: true, reset: resetView(cancelled, now) })
      : answer({ error: "No reset is waiting" }, 409);
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't cancel the reset" }, 500);
  }
}
