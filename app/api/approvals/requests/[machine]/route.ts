import { getDb } from "@/lib/db";
import type { TierAAction } from "@/lib/owner-approval/actions";
import {
  approvalsOff,
  approvedByKey,
  ownerApproved,
} from "@/lib/owner-approval/gate";
import {
  answer,
  askerOf,
  ownerWrite,
  smallJson,
} from "@/lib/owner-approval/http";
import {
  addMacFromRequest,
  dismissMacRequest,
  macRequest,
  shortKeyId,
} from "@/lib/owner-approval/mac-link";
import { getMode } from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ machine: string }>;
}

/** The machine id from the path, or "" */
function machineOf(request: Request): string {
  try {
    const parts = new URL(request.url).pathname.split("/");
    return decodeURIComponent(parts[parts.length - 1] ?? "");
  } catch {
    return "";
  }
}

/**
 * What the approver is shown: the Mac's name and the key id it shows in
 * its own window, so the owner can compare the two
 */
function addAction(request: Request, body: unknown): TierAAction | null {
  const keyId =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>).keyId
      : undefined;
  const asked = macRequest(getDb(), machineOf(request), Date.now());
  // Gone, or another key: the route answers
  if (!asked || asked.keyId !== keyId) return null;
  return {
    kind: "approval.enrol",
    params: {
      device: `${asked.deviceName}, key ${shortKeyId(asked.keyId)}`,
    },
  };
}

// POST /api/approvals/requests/<machine id> { keyId } - the owner adds the
// Mac that asked over the link to approve owner changes (Settings, Phone
// approval). The same enrol gate as an iPhone: with ask-first on an
// approver already added must approve it; with it off, the owner's proof.
// Only the request for exactly keyId is added. Never a chat. 404 with
// Labs' phoneApproval off
async function add(request: Request, { params }: Context) {
  const off = approvalsOff();
  if (off) return off;
  const refused = ownerWrite(request);
  if (refused) return refused;
  const { machine } = await params;
  const body = await smallJson(request);
  if (!body || typeof body.keyId !== "string")
    return answer({ error: "Send { keyId }" }, 400);
  try {
    const db = getDb();
    const approvedBy = approvedByKey(request);
    if (getMode(db) === "on" && !approvedBy)
      return answer({ error: "This needs your iPhone or Mac" }, 428);
    const key = addMacFromRequest(db, {
      machineId: machine,
      keyId: body.keyId,
      approvedBy,
      now: Date.now(),
      asker: askerOf(request),
    });
    if (key === "gone")
      return answer(
        { error: "That Mac isn't asking any more. Ask again from it" },
        404
      );
    if (key === "duplicate")
      return answer({ error: "That key is already here" }, 409);
    return answer({ key }, 201);
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't add the Mac" }, 500);
  }
}

export const POST = ownerApproved(add, {
  action: addAction,
  needed: () => getMode(getDb()) === "on",
});

// DELETE /api/approvals/requests/<machine id> - the owner dismisses a Mac's
// request. Saying no hands nothing out: the owner's ordinary proof
export async function DELETE(request: Request, { params }: Context) {
  const off = approvalsOff();
  if (off) return off;
  const refused = ownerWrite(request);
  if (refused) return refused;
  const { machine } = await params;
  try {
    return dismissMacRequest(getDb(), machine)
      ? answer({ dismissed: true })
      : answer({ error: "Nothing asking from that machine" }, 404);
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't dismiss it" }, 500);
  }
}
