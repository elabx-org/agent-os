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
  ownerRead,
  ownerWrite,
  smallJson,
} from "@/lib/owner-approval/http";
import { cancelReset } from "@/lib/owner-approval/reset";
import { getMode, setMode, usableKeys } from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

// GET /api/approvals/mode - { mode, keys }: whether owner changes wait for
// the iPhone, and how many usable keys could approve. The owner's own page.
// 404 with Labs' phoneApproval off
export async function GET(request: Request) {
  const off = approvalsOff();
  if (off) return off;
  const refused = ownerRead(request);
  if (refused) return refused;
  try {
    const db = getDb();
    return answer({ mode: getMode(db), keys: usableKeys(db).length });
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't read it" }, 500);
  }
}

function modeAction(_request: Request, body: unknown): TierAAction | null {
  const mode =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>).mode
      : undefined;
  if (mode !== "on" && mode !== "off") return null;
  // No change: the route answers with what is
  if (mode === getMode(getDb())) return null;
  return {
    kind: mode === "on" ? "approval.on" : "approval.off",
    params: {},
  };
}

/**
 * Whether a mode change needs the phone: once any usable key exists, both
 * ways; and with the mode on, always (no keys left: no way round it)
 */
function modeNeedsPhone(): boolean {
  const db = getDb();
  return getMode(db) === "on" || usableKeys(db).length > 0;
}

// PUT /api/approvals/mode { mode: "on" | "off" } - turns phone approval's
// checks on or off. Needs a usable key to turn on; once a key is enrolled
// both directions need the phone. Never a chat
async function put(request: Request) {
  const off = approvalsOff();
  if (off) return off;
  const refused = ownerWrite(request);
  if (refused) return refused;
  const body = await smallJson(request);
  const mode = body?.mode;
  if (mode !== "on" && mode !== "off")
    return answer({ error: "On or off?" }, 400);
  try {
    const db = getDb();
    const before = getMode(db);
    if (mode === before) return answer({ mode });
    if (mode === "on" && usableKeys(db).length === 0)
      return answer({ error: "Add your iPhone first" }, 409);
    const keyId = approvedByKey(request);
    if (modeNeedsPhone() && !keyId)
      return answer({ error: "This needs your iPhone or Mac" }, 428);
    setMode(db, mode, Date.now(), { keyId, asker: askerOf(request) });
    // Turned off with the phone in hand: a waiting lost-phone reset has
    // nothing left to do, and must not remove the phones later
    if (mode === "off")
      cancelReset(db, { now: Date.now(), asker: askerOf(request) });
    return answer({ mode });
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't change it" }, 500);
  }
}

export const PUT = ownerApproved(put, {
  action: modeAction,
  needed: modeNeedsPhone,
});
