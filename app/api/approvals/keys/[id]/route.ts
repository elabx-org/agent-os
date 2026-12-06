import { getDb } from "@/lib/db";
import type { TierAAction } from "@/lib/owner-approval/actions";
import {
  approvalsOff,
  approvedByKey,
  ownerApproved,
} from "@/lib/owner-approval/gate";
import { answer, askerOf, ownerWrite } from "@/lib/owner-approval/http";
import {
  getKey,
  getMode,
  revokeKey,
  usableKeys,
} from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

/** The key's id from the path, or null */
function idOf(request: Request): string | null {
  try {
    const parts = new URL(request.url).pathname.split("/");
    return decodeURIComponent(parts[parts.length - 1] ?? "") || null;
  } catch {
    return null;
  }
}

/** With the mode on, the last usable key can't go: nothing could approve */
function lastKeyWhileOn(id: string): boolean {
  const db = getDb();
  const usable = usableKeys(db);
  return getMode(db) === "on" && usable.length === 1 && usable[0].id === id;
}

function revokeAction(request: Request): TierAAction | null {
  const id = idOf(request);
  const key = id ? getKey(getDb(), id) : null;
  // Unknown, already revoked, or refused anyway: the route answers
  if (!key || key.revokedAt !== null || lastKeyWhileOn(key.id)) return null;
  return { kind: "approval.revoke", params: { device: key.deviceName } };
}

// DELETE /api/approvals/keys/<id> - revokes an enrolled iPhone key. With
// the mode on it needs the phone (ownerApproved), and the last usable key
// can't be revoked until the mode is off. Never a chat. 404 with Labs'
// phoneApproval off
async function revoke(request: Request, { params }: Context) {
  const off = approvalsOff();
  if (off) return off;
  const refused = ownerWrite(request);
  if (refused) return refused;
  const { id } = await params;
  try {
    const db = getDb();
    const key = getKey(db, id);
    if (!key || key.revokedAt !== null)
      return answer({ error: "No such key" }, 404);
    if (lastKeyWhileOn(key.id))
      return answer(
        {
          error:
            "This is the only phone or Mac that can approve. Turn phone approval off first",
        },
        409
      );
    if (getMode(db) === "on" && !approvedByKey(request))
      return answer({ error: "This needs your iPhone or Mac" }, 428);
    const revoked = revokeKey(db, key.id, Date.now(), askerOf(request));
    return revoked
      ? answer({ key: revoked })
      : answer({ error: "No such key" }, 404);
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't remove the key" }, 500);
  }
}

export const DELETE = ownerApproved(revoke, {
  action: revokeAction,
  needed: () => getMode(getDb()) === "on",
});
