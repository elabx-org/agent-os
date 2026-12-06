import { getDb } from "@/lib/db";
import { approvalsOff } from "@/lib/owner-approval/gate";
import {
  answer,
  askerOf,
  ownerRead,
  ownerWrite,
} from "@/lib/owner-approval/http";
import {
  completeDueReset,
  pendingReset,
  resetDurationMs,
  resetView,
  startReset,
  type ResetView,
} from "@/lib/owner-approval/reset";
import { resetTickSoon } from "@/lib/owner-approval/reset-notice";
import { getMode, type ApprovalMode } from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

export interface ApprovalResetView {
  /** The reset waiting to complete, or null */
  reset: ResetView | null;
  mode: ApprovalMode;
  /** How long a reset started now would wait */
  durationMs: number;
}

// GET /api/approvals/reset - the lost-phone reset waiting to complete (with
// the time left), the mode and how long a new one would wait. A reset whose
// time has come completes here too, as on the loop. The owner's own page.
// 404 with Labs' phoneApproval off
export async function GET(request: Request) {
  const off = approvalsOff();
  if (off) return off;
  const refused = ownerRead(request);
  if (refused) return refused;
  try {
    const db = getDb();
    const now = Date.now();
    if (completeDueReset(db, now)) resetTickSoon();
    const pending = pendingReset(db);
    const view: ApprovalResetView = {
      reset: pending ? resetView(pending, now) : null,
      mode: getMode(db),
      durationMs: resetDurationMs(),
    };
    return answer(view);
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't read it" }, 500);
  }
}

// POST /api/approvals/reset - starts a lost-phone reset: after the wait
// (24 hours), unless cancelled, ask-first turns off and every phone is
// removed. Grants nothing before then. The owner's ordinary proof, never
// a chat or a linked machine; only with ask-first on, one at a time, at
// most 3 started in 24 hours. Every device is told straight away. 404 with
// Labs' phoneApproval off
export async function POST(request: Request) {
  const off = approvalsOff();
  if (off) return off;
  const refused = ownerWrite(request);
  if (refused) return refused;
  try {
    const db = getDb();
    const now = Date.now();
    const started = startReset(db, {
      now,
      asker: askerOf(request),
      durationMs: resetDurationMs(),
    });
    if (!started.ok) {
      if (started.reason === "mode_off")
        return answer({ error: "Ask-first is off; nothing to reset" }, 409);
      if (started.reason === "pending")
        return answer(
          {
            error: "A reset is already waiting",
            reset: started.reset ? resetView(started.reset, now) : null,
          },
          409
        );
      return answer(
        {
          error:
            "Three resets were started in the last 24 hours. Try again later",
        },
        429
      );
    }
    resetTickSoon();
    return answer({ reset: resetView(started.reset, now) }, 201);
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't start the reset" }, 500);
  }
}
