import {
  isTodoId,
  refusalJson,
  todoBody,
  todosFailed,
  todosGuard,
  todosJson,
} from "@/lib/todos/guard";
import { cleanName } from "@/lib/todos/rules";
import { hubSession, startTarget } from "@/lib/todos/server";
import { getTodo, startTodo } from "@/lib/todos/store";
import { HERE, TODO_REFUSALS } from "@/lib/todos/types";
import { ownerApproved } from "@/lib/owner-approval/gate";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

// POST /api/todos/[id]/start - { target, sessionId, sessionName? }: links
// the chat the owner's page just started from this to-do (on this server,
// POST /api/sessions; on a linked machine that allows agents, the same
// route there) and moves it out of To do. The owner's page only: a chat
// can never start a to-do
async function handlePost(request: Request, { params }: Params) {
  const guard = todosGuard(request, "owner");
  if ("refuse" in guard) return guard.refuse;
  const { id } = await params;
  if (!isTodoId(id))
    return refusalJson({
      status: 404,
      code: "gone",
      error: TODO_REFUSALS.gone,
    });
  const read = await todoBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    const body = read.body as Record<string, unknown> | null;
    const target = startTarget(body?.target);
    const sessionId =
      typeof body?.sessionId === "string" &&
      /^[\w-]{1,64}$/.test(body.sessionId)
        ? body.sessionId
        : null;
    if (!target || !sessionId)
      return refusalJson({
        status: 400,
        code: "bad_body",
        error: TODO_REFUSALS.badBody,
      });
    const todo = getTodo(id);
    if (!todo)
      return refusalJson({
        status: 404,
        code: "gone",
        error: TODO_REFUSALS.gone,
      });
    if (todo.state !== "todo")
      return refusalJson({
        status: 409,
        code: "not_todo",
        error: TODO_REFUSALS.notTodo,
      });
    let name =
      typeof body?.sessionName === "string" ? cleanName(body.sessionName) : "";
    if (target === HERE) {
      const session = hubSession(sessionId);
      if (!session)
        return refusalJson({
          status: 400,
          code: "no_chat",
          error: "That chat isn't on this server.",
        });
      name = cleanName(session.name);
    }
    const started = startTodo(id, {
      sessionId,
      target,
      name: name || null,
    });
    if (!started)
      return refusalJson({
        status: 409,
        code: "not_todo",
        error: TODO_REFUSALS.notTodo,
      });
    return todosJson({ todo: started });
  } catch (error) {
    return todosFailed(error);
  }
}

export const POST = ownerApproved(handlePost);
