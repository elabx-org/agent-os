import {
  autoJson,
  failed,
  isGoalId,
  jsonBody,
  ownerGuard,
  refusalJson,
} from "@/lib/automations/guard";
import { readClaudeState } from "@/lib/claude-state";
import { getDb, queries, type Session } from "@/lib/db";
import { goalNotice, inFullAccess, stopWhy } from "@/lib/goals/rules";
import { tellOwner } from "@/lib/automations/server";
import { ownerAction, type GoalAction } from "@/lib/goals/runner";
import { goalStore } from "@/lib/goals/store";
import { GOAL_REFUSALS } from "@/lib/goals/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const ACTIONS: GoalAction[] = ["pause", "resume", "end", "dismiss"];

const gone = () =>
  refusalJson({ status: 404, code: "gone", error: GOAL_REFUSALS.gone });

// PATCH /api/goals/[id] - { action: "pause" | "resume" | "end" |
// "dismiss" }. The owner's page only. Resume is refused for a chat in
// Full access; dismiss closes a finished goal's result on the chat
export async function PATCH(request: Request, { params }: Params) {
  const refuse = ownerGuard(request, "write");
  if (refuse) return refuse;
  const { id } = await params;
  if (!isGoalId(id)) return gone();
  const read = await jsonBody(request);
  if ("refuse" in read) return read.refuse;
  const body = read.body as Record<string, unknown> | null;
  const action = body?.action;
  if (
    !body ||
    Object.keys(body).some((k) => k !== "action") ||
    !(ACTIONS as unknown[]).includes(action)
  )
    return refusalJson({
      status: 400,
      code: "bad_body",
      error: GOAL_REFUSALS.badBody,
    });
  try {
    const store = goalStore();
    const goal = store.get(id);
    if (!goal) return gone();
    if (action === "resume") {
      const session = queries.getSession(getDb()).get(goal.sessionId) as
        | Session
        | undefined;
      if (session && inFullAccess(session, readClaudeState(session.id).mode))
        return refusalJson({
          status: 409,
          code: "full_access",
          error: GOAL_REFUSALS.fullAccess,
        });
    }
    if (!ownerAction(store, goal, action as GoalAction, Date.now()))
      return refusalJson({
        status: 409,
        code: "not_now",
        error: GOAL_REFUSALS.notNow,
      });
    if (action === "end") {
      const session = queries.getSession(getDb()).get(goal.sessionId) as
        | Session
        | undefined;
      // The owner did it: kept in the list, not pushed
      tellOwner(
        goalNotice(
          goal,
          session?.name?.trim() || "a chat",
          { kind: "owner", why: stopWhy("owner", goal) },
          Date.now()
        ),
        goal.sessionId,
        false
      );
    }
    return autoJson({ goal: store.get(id) });
  } catch (error) {
    return failed(error, "goals");
  }
}
