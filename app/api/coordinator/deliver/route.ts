import {
  coordBody,
  coordFailed,
  coordGuard,
  coordJson,
  refusalJson,
} from "@/lib/coordinator/guard";
import { copyIn, findWorkerFile, removeCopies } from "@/lib/coordinator/files";
import { deliverInput } from "@/lib/coordinator/rules";
import { workerFolder, workerTask } from "@/lib/coordinator/server";
import { coordStore, newItemId } from "@/lib/coordinator/store";
import { COORD_REFUSALS, FILES_PER_TASK } from "@/lib/coordinator/types";

export const dynamic = "force-dynamic";

// POST /api/coordinator/deliver - { kind ("page" | "note" | "file"), title,
// url? (a page's https link), note? (a note's text), path? (a file in the
// worker's own working folder) }: the deliver tool. Only a worker chat on
// this server, for the task it works on; the same title from the same task
// is its next version. A file is copied into the plan's store
// (lib/coordinator/files.ts): only from inside the folder its chat started
// in, no link out, at most 25 MB, at most 20 per task. Never the owner's
// page or another chat: 403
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
    const store = coordStore();
    let file:
      | { id: string; keptId: string; size: number; type: string }
      | undefined;
    if (input.value.kind === "file") {
      if (store.filesOfTask(task.id) >= FILES_PER_TASK)
        return refusalJson({
          status: 409,
          code: "too_many_files",
          error: COORD_REFUSALS.tooManyFiles,
        });
      const folder = workerFolder(actor.sessionId);
      if (!folder) return workersOnly();
      const found = await findWorkerFile(folder, input.value.ref);
      if (!found.ok) return refusalJson(found.refuse);
      const id = newItemId();
      const copied = await copyIn(found, task.planId, id);
      if (!copied.ok) return refusalJson(copied.refuse);
      file = { id, keptId: id, size: copied.size, type: copied.type };
      // The path as it is in the worker's folder, links resolved
      input.value.ref = found.rel;
    }
    const made = store.deliver(
      task,
      actor.sessionId,
      input.value,
      Date.now(),
      file
    );
    if ("refuse" in made) {
      if (file) await removeCopies([{ planId: task.planId, keptId: file.id }]);
      return refusalJson(made.refuse);
    }
    return coordJson(
      {
        item: {
          id: made.row.id,
          kind: made.row.kind,
          title: made.row.title,
          version: made.row.version,
          taskId: made.row.taskId,
          ...(file ? { size: file.size } : {}),
        },
      },
      201
    );
  } catch (error) {
    return coordFailed(error);
  }
}
