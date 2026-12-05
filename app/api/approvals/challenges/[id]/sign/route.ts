import { getDb } from "@/lib/db";
import { approvalsOff } from "@/lib/owner-approval/gate";
import { answer, phoneCaller, smallJson } from "@/lib/owner-approval/http";
import { approveChallenge, type SignFailure } from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

const STATUS: Record<SignFailure, number> = {
  not_found: 404,
  not_pending: 409,
  expired: 410,
  unknown_key: 403,
  revoked_key: 403,
  malformed_signature: 400,
  malformed_key: 500,
  wrong_curve: 500,
  wrong_domain: 500,
  malformed_challenge: 500,
  bad_signature: 403,
  already_used: 409,
};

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
        STATUS[result.reason]
      );
    return answer({ approved: true, keyId: result.key.id });
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't check the signature" }, 500);
  }
}
