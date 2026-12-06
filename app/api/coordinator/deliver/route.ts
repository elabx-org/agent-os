import {
  coordBody,
  coordFailed,
  coordGuard,
  coordJson,
  refusalJson,
} from "@/lib/coordinator/guard";
import { deliverInput } from "@/lib/coordinator/rules";
import { workerTask } from "@/lib/coordinator/server";
import { coordStore } from "@/lib/coordinator/store";
import { COORD_REFUSALS } from "@/lib/coordinator/types";

export const dynamic = "force-dynamic";

// POST /api/coordinator/deliver - { kind ("page" | "note"), title, url? (a
// page's https link), note? (a note's text) }: the deliver tool. Only a
// worker chat on this server, for the task it works on; the same title
// from the same task is its next version. A file is refused (not kept yet).
// Never the owner's page or another chat: 403
export async function POST(request: Request) {
  const guard = coordGuard(request, "write");
  if ("refuse" in guard) return guard.refuse;
  const { actor } = guard;
  const workersOnly = () =>
    refusalJson({
      status: 403,
      code: "workers_only",
      error: COORD_REFUSALS.workersOnly,
    });
  if (actor.kind !== "agent" || !actor.sessionId) return workersOnly();
  const read = await coordBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    const task = workerTask(actor.sessionId);
    if (!task) return workersOnly();
    const input = deliverInput(read.body);
    if (!input.ok) return refusalJson(input.refusal);
    const made = coordStore().deliver(task, actor.sessionId, input.value);
    if ("refuse" in made) return refusalJson(made.refuse);
    return coordJson(
      {
        item: {
          id: made.row.id,
          kind: made.row.kind,
          title: made.row.title,
          version: made.row.version,
          taskId: made.row.taskId,
        },
      },
      201
    );
  } catch (error) {
    return coordFailed(error);
  }
}
