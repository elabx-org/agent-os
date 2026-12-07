import {
  autoJson,
  failed,
  isAutomationId,
  ownerGuard,
  refusalJson,
} from "@/lib/automations/guard";
import { runNow } from "@/lib/automations/runner";
import { liveRunnerDeps } from "@/lib/automations/server";
import { AUTO_REFUSALS } from "@/lib/automations/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

// POST /api/automations/[id]/run - Try it once: starts one chat with its
// text, on or off, outside its schedule (its next slot stays; a failure
// doesn't count towards pausing it), within the hourly cap and one start at
// a time. Marked "now" in its runs: Tried by you. The owner's page only (no
// phone approval applies to automations). Answers the run ({ run }),
// started or failed; refused while its machine is offline
export async function POST(request: Request, { params }: Params) {
  const refuse = ownerGuard(request, "write");
  if (refuse) return refuse;
  const { id } = await params;
  if (!isAutomationId(id))
    return refusalJson({
      status: 404,
      code: "gone",
      error: AUTO_REFUSALS.gone,
    });
  try {
    const answer = await runNow(id, liveRunnerDeps());
    if (!answer.ok)
      return refusalJson({
        status: answer.status,
        code: answer.code,
        error: answer.error,
      });
    return autoJson({ run: answer.run });
  } catch (error) {
    return failed(error, "automations");
  }
}
