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

// POST /api/automations/[id]/run - Run now: starts one chat with its text,
// on or off, outside its schedule, within the hourly cap and one start at
// a time. The owner's page only. Answers the run ({ run }), started or
// failed; refused while its machine is offline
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
