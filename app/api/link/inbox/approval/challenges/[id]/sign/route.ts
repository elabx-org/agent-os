import { getDb } from "@/lib/db";
import {
  answer,
  SIGN_FAILURE_STATUS,
  smallJson,
} from "@/lib/owner-approval/http";
import { macInbox } from "@/lib/owner-approval/mac-inbox";
import { machineKey } from "@/lib/owner-approval/mac-link";
import { approveChallenge } from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

// POST /api/link/inbox/approval/challenges/<id>/sign { keyId, signature } -
// a linked Mac approves, checked exactly as the iPhone's signature
// (approveChallenge), and only with that machine's own added key. Only
// through the link, 404 with phoneApproval off
export async function POST(request: Request, { params }: Context) {
  const inbox = macInbox(request);
  if (!inbox.ok) return inbox.response;
  const { id } = await params;
  const body = await smallJson(request);
  if (!body) return answer({ error: "Send { keyId, signature }" }, 400);
  try {
    const db = getDb();
    if (!machineKey(db, inbox.machine.id, body.keyId))
      return answer({ error: "not_approved", reason: "not_this_machine" }, 403);
    const result = approveChallenge(db, {
      id,
      keyId: body.keyId,
      signature: body.signature,
      now: Date.now(),
    });
    if (!result.ok)
      return answer(
        { error: "not_approved", reason: result.reason },
        SIGN_FAILURE_STATUS[result.reason]
      );
    return answer({ approved: true, keyId: result.key.id });
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't check the signature" }, 500);
  }
}
