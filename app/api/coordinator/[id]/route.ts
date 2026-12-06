import {
  coordBody,
  coordFailed,
  coordGuard,
  coordJson,
  isPlanId,
  refusalJson,
} from "@/lib/coordinator/guard";
import { mayChange, planPatch } from "@/lib/coordinator/rules";
import { removePlanFiles } from "@/lib/coordinator/files";
import { ownerAction } from "@/lib/coordinator/runner";
import { deliveredBy, workerRunning } from "@/lib/coordinator/server";
import { coordStore } from "@/lib/coordinator/store";
import { releasePlanWorktrees } from "@/lib/coordinator/worktrees";
import {
  COORD_REFUSALS,
  type CoordActor,
  type Plan,
  type PlanResponse,
} from "@/lib/coordinator/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const gone = () =>
  refusalJson({ status: 404, code: "gone", error: COORD_REFUSALS.gone });

/** The plan, when this caller may see it: a chat only its own */
function planFor(id: string, actor: CoordActor): Plan | null {
  if (!isPlanId(id)) return null;
  const plan = coordStore().get(id);
  if (!plan || !mayChange(plan, actor)) return null;
  return plan;
}

// GET /api/coordinator/[id] - one plan, what its workers delivered and the
// last day's answers from the Work panel (PlanResponse). The owner's page,
// or the plan's own chat
export async function GET(request: Request, { params }: Params) {
  const guard = coordGuard(request, "read");
  if ("refuse" in guard) return guard.refuse;
  const { id } = await params;
  try {
    const plan = planFor(id, guard.actor);
    if (!plan) return gone();
    const body: PlanResponse = {
      plan,
      delivered: deliveredBy(plan),
      answered: coordStore().answered(plan.id),
    };
    return coordJson(body);
  } catch (error) {
    return coordFailed(error);
  }
}

// PATCH /api/coordinator/[id] - { title?, slots? (1-4), action? ("pause",
// "resume", "stop") }. The plan's own chat may retitle it; slots and the
// actions are the owner's page's alone. Stop starts nothing more; the
// workers already started keep their chats
export async function PATCH(request: Request, { params }: Params) {
  const guard = coordGuard(request, "write");
  if ("refuse" in guard) return guard.refuse;
  const { id } = await params;
  const read = await coordBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    const plan = planFor(id, guard.actor);
    if (!plan) return gone();
    const patch = planPatch(read.body, guard.actor);
    if (!patch.ok) return refusalJson(patch.refusal);
    const store = coordStore();
    if (patch.value.action) {
      if (!ownerAction(store, plan, patch.value.action))
        return refusalJson({
          status: 409,
          code: "not_now",
          error:
            plan.state !== "running"
              ? COORD_REFUSALS.ended
              : patch.value.action === "pause"
                ? "It is paused already."
                : "It isn't paused.",
        });
    }
    if (patch.value.title !== undefined || patch.value.slots !== undefined)
      store.updatePlan(plan.id, {
        title: patch.value.title,
        slots: patch.value.slots,
      });
    return coordJson({ plan: store.get(plan.id) });
  } catch (error) {
    return coordFailed(error);
  }
}

// DELETE /api/coordinator/[id] - the plan, its tasks, what was delivered
// (files' copies too) and answered. The owner's page only. The worker chats
// stay, as chats. Each worker's worktree is removed only when it is clean,
// its branch holds nothing new and its chat isn't running; otherwise it is
// kept and listed (GET /api/coordinator/worktrees) for the owner to remove
export async function DELETE(request: Request, { params }: Params) {
  const guard = coordGuard(request, "owner");
  if ("refuse" in guard) return guard.refuse;
  const { id } = await params;
  try {
    const plan = planFor(id, guard.actor);
    if (!plan) return gone();
    const store = coordStore();
    const worktrees = await releasePlanWorktrees(store, plan.id, (taskId) =>
      workerRunning(plan.tasks.find((t) => t.id === taskId))
    );
    store.remove(plan.id);
    await removePlanFiles(plan.id);
    return coordJson({ ok: true, worktrees });
  } catch (error) {
    return coordFailed(error);
  }
}
