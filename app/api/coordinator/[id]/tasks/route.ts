import {
  coordBody,
  coordFailed,
  coordGuard,
  coordJson,
  isPlanId,
  refusalJson,
} from "@/lib/coordinator/guard";
import { mayChange, tasksOf } from "@/lib/coordinator/rules";
import { machinesAllowed } from "@/lib/coordinator/server";
import { coordStore } from "@/lib/coordinator/store";
import { COORD_REFUSALS, TASKS_MAX } from "@/lib/coordinator/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

// POST /api/coordinator/[id]/tasks - { tasks: [{ title, text?, machine?,
// after? }] }: new tasks at the end of a running plan (add_task). The
// plan's own chat or the owner's page. They start from the server loop
export async function POST(request: Request, { params }: Params) {
  const guard = coordGuard(request, "write");
  if ("refuse" in guard) return guard.refuse;
  const { id } = await params;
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
    if (plan.state !== "running")
      return refusalJson({
        status: 409,
        code: "ended",
        error: COORD_REFUSALS.ended,
      });
    const body = read.body as { tasks?: unknown } | null;
    const tasks = tasksOf(body?.tasks, plan.tasks);
    if (!tasks.ok) return refusalJson(tasks.refusal);
    if (!machinesAllowed(tasks.value.map((t) => t.machine)))
      return refusalJson({
        status: 400,
        code: "machine",
        error: COORD_REFUSALS.machine,
      });
    const ids = store.append(plan.id, tasks.value, TASKS_MAX);
    if (!ids)
      return refusalJson({
        status: 409,
        code: "too_many",
        error: COORD_REFUSALS.tooManyTasks,
      });
    return coordJson({ plan: store.get(plan.id), added: ids }, 201);
  } catch (error) {
    return coordFailed(error);
  }
}
