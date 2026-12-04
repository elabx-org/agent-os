import {
  isTodoId,
  refusalJson,
  todosFailed,
  todosGuard,
  todosJson,
} from "@/lib/todos/guard";
import { markDone } from "@/lib/todos/store";
import { TODO_REFUSALS } from "@/lib/todos/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

// POST /api/todos/[id]/done - the owner marks it done (started or not).
// The owner's page only: a chat can ask to close its own, never close it
export async function POST(request: Request, { params }: Params) {
  const guard = todosGuard(request, "owner");
  if ("refuse" in guard) return guard.refuse;
  const { id } = await params;
  try {
    const todo = isTodoId(id) ? markDone(id) : null;
    return todo
      ? todosJson({ todo })
      : refusalJson({ status: 404, code: "gone", error: TODO_REFUSALS.gone });
  } catch (error) {
    return todosFailed(error);
  }
}
