import {
  isTodoId,
  refusalJson,
  todosFailed,
  todosGuard,
  todosJson,
} from "@/lib/todos/guard";
import { reopenTodo } from "@/lib/todos/store";
import { TODO_REFUSALS } from "@/lib/todos/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

// POST /api/todos/[id]/reopen - a done to-do goes back to following its
// chat, or to the end of To do if it never started. The owner's page only
export async function POST(request: Request, { params }: Params) {
  const guard = todosGuard(request, "owner");
  if ("refuse" in guard) return guard.refuse;
  const { id } = await params;
  try {
    const todo = isTodoId(id) ? reopenTodo(id) : null;
    return todo
      ? todosJson({ todo })
      : refusalJson({ status: 404, code: "gone", error: TODO_REFUSALS.gone });
  } catch (error) {
    return todosFailed(error);
  }
}
