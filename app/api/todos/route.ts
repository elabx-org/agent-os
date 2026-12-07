import {
  refusalJson,
  todoBody,
  todosFailed,
  todosGuard,
  todosJson,
} from "@/lib/todos/guard";
import { planCreate } from "@/lib/todos/rules";
import { checkWhere } from "@/lib/todos/server";
import { countTodos, insertTodo, listTodos } from "@/lib/todos/store";
import { TODO_REFUSALS, TODOS_MAX } from "@/lib/todos/types";

export const dynamic = "force-dynamic";

// GET /api/todos[?project=<id>] - every to-do (TodosResponse). The owner's
// page or a chat. Labs' To-dos only, on the hub only
export async function GET(request: Request) {
  const guard = todosGuard(request, "read");
  if ("refuse" in guard) return guard.refuse;
  try {
    const project = new URL(request.url).searchParams.get("project");
    const todos = listTodos().filter(
      (t) => !project || t.projectId === project
    );
    return todosJson({ todos });
  } catch (error) {
    return todosFailed(error);
  }
}

// POST /api/todos - a new to-do at the end of To do, numbered in its
// project: { title, notes?, projectId?, projectName?, machine?, priority?,
// due? }. The owner's page or a chat (never priority or due); a chat's is
// marked "Added by <chat>" and never starts by itself
export async function POST(request: Request) {
  const guard = todosGuard(request, "write");
  if ("refuse" in guard) return guard.refuse;
  const read = await todoBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    const plan = planCreate(read.body, guard.actor);
    if (!plan.ok) return refusalJson(plan.refusal);
    const where = checkWhere(plan.fields, guard.actor);
    if (!where.ok) return refusalJson(where.refusal);
    if (countTodos() >= TODOS_MAX)
      return refusalJson({
        status: 409,
        code: "too_many",
        error: TODO_REFUSALS.tooMany,
      });
    const todo = insertTodo(plan.fields, guard.actor);
    return todosJson({ todo }, 201);
  } catch (error) {
    return todosFailed(error);
  }
}
