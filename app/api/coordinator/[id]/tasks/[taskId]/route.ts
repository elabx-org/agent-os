import {
  coordBody,
  coordFailed,
  coordGuard,
  coordJson,
  isPlanId,
  isTaskId,
  refusalJson,
} from "@/lib/coordinator/guard";
import { mayChange, taskPatch } from "@/lib/coordinator/rules";
import { machinesAllowed } from "@/lib/coordinator/server";
import { coordStore } from "@/lib/coordinator/store";
import { COORD_REFUSALS } from "@/lib/coordinator/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; taskId: string }> };

// PATCH /api/coordinator/[id]/tasks/[taskId] - { title?, text?, machine?,
// after?, state? ("queued" for a stopped task, "done" for one that
// started), result?, remove? }: update_task. The plan's own chat or the
// owner's page, on a running plan. Nothing here answers a worker or
// changes its permission
export async function PATCH(request: Request, { params }: Params) {
  const guard = coordGuard(request, "write");
  if ("refuse" in guard) return guard.refuse;
  const { id, taskId } = await params;
  const read = await coordBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    const store = coordStore();
    const plan = isPlanId(id) ? store.get(id) : null;
    if (!plan || !mayChange(plan, guard.actor))
      return refusalJson({
        status: 404,
        code: "gone",
        error: COORD_REFUSALS.gone,
      });
    const task = isTaskId(taskId)
      ? plan.tasks.find((t) => t.id === taskId)
      : undefined;
    if (!task)
      return refusalJson({
        status: 404,
        code: "task_gone",
        error: COORD_REFUSALS.taskGone,
      });
    if (plan.state !== "running")
      return refusalJson({
        status: 409,
        code: "ended",
        error: COORD_REFUSALS.ended,
      });
    const patch = taskPatch(read.body, task, plan.tasks);
    if (!patch.ok) return refusalJson(patch.refusal);
    if (
      patch.value.machine !== undefined &&
      !machinesAllowed([patch.value.machine])
    )
      return refusalJson({
        status: 400,
        code: "machine",
        error: COORD_REFUSALS.machine,
      });
    store.patchTask(task, patch.value);
    return coordJson({ plan: store.get(plan.id) });
  } catch (error) {
    return coordFailed(error);
  }
}
