import { getDb } from "@/lib/db";
import { approvalsOff } from "@/lib/owner-approval/gate";
import {
  answer,
  phoneCaller,
  SIGN_FAILURE_STATUS,
  smallJson,
} from "@/lib/owner-approval/http";
import { approveChallenge } from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

// POST /api/approvals/challenges/<id>/sign { keyId, signature } - the
// owner's iPhone approves: signature is base64 of the DER (X9.62) ECDSA
// P-256 SHA-256 signature over the challenge's exact bytes, by the
// enrolled, unrevoked key keyId. The signature is the proof; the caller
// must also be signed in when sign-in is set up, and never a chat or the
// link. 404 with the flag off
export async function POST(request: Request, { params }: Context) {
  const off = approvalsOff();
  if (off) return off;
  const refused = phoneCaller(request);
  if (refused) return refused;
  const { id } = await params;
  const body = await smallJson(request);
  if (!body) return answer({ error: "Send { keyId, signature }" }, 400);
  try {
    const result = approveChallenge(getDb(), {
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
