import {
  isTodoId,
  refusalJson,
  todoBody,
  todosFailed,
  todosGuard,
  todosJson,
} from "@/lib/todos/guard";
import { planUpdate } from "@/lib/todos/rules";
import { checkWhere } from "@/lib/todos/server";
import { deleteTodo, getTodo, listEvents, updateTodo } from "@/lib/todos/store";
import { timeline } from "@/lib/todos/view";
import { TODO_REFUSALS } from "@/lib/todos/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const gone = () =>
  refusalJson({ status: 404, code: "gone", error: TODO_REFUSALS.gone });

// GET /api/todos/[id] - one to-do and its timeline (TodoResponse): what
// was stored as it happened, and for older to-dos what the record says.
// The owner's page or a chat
export async function GET(request: Request, { params }: Params) {
  const guard = todosGuard(request, "read");
  if ("refuse" in guard) return guard.refuse;
  const { id } = await params;
  if (!isTodoId(id)) return gone();
  try {
    const todo = getTodo(id);
    return todo
      ? todosJson({ todo, timeline: timeline(todo, listEvents(id)) })
      : gone();
  } catch (error) {
    return todosFailed(error);
  }
}

// PATCH /api/todos/[id] - { title?, notes?, appendNote?, projectId?,
// projectName?, machine?, position?, askToClose?, priority?, due? }. The
// owner's page, or a chat within lib/todos/rules.ts planUpdate: never the
// state, the chat link, the order, the priority or the due day, and only a
// note once it has started
export async function PATCH(request: Request, { params }: Params) {
  const guard = todosGuard(request, "write");
  if ("refuse" in guard) return guard.refuse;
  const { id } = await params;
  if (!isTodoId(id)) return gone();
  const read = await todoBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    const todo = getTodo(id);
    if (!todo) return gone();
    const plan = planUpdate(todo, read.body, guard.actor);
    if (!plan.ok) return refusalJson(plan.refusal);
    const changes = plan.changes;
    if (
      changes.projectId !== undefined ||
      changes.machine !== undefined ||
      changes.projectName !== undefined
    ) {
      const fields = {
        projectId: changes.projectId,
        projectName: changes.projectName,
        machine: changes.machine === undefined ? todo.machine : changes.machine,
      };
      const where = checkWhere(fields, guard.actor);
      if (!where.ok) return refusalJson(where.refusal);
      // checkWhere names a project here from its record
      if (fields.projectId !== undefined) changes.projectId = fields.projectId;
      if (fields.projectName !== undefined)
        changes.projectName = fields.projectName;
    }
    return todosJson({ todo: updateTodo(id, changes) });
  } catch (error) {
    return todosFailed(error);
  }
}

// DELETE /api/todos/[id] - the owner's page only
export async function DELETE(request: Request, { params }: Params) {
  const guard = todosGuard(request, "owner");
  if ("refuse" in guard) return guard.refuse;
  const { id } = await params;
  if (!isTodoId(id)) return gone();
  try {
    return deleteTodo(id) ? todosJson({ deleted: true }) : gone();
  } catch (error) {
    return todosFailed(error);
  }
}
