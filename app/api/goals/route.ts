import {
  autoJson,
  failed,
  jsonBody,
  ownerGuard,
  refusalJson,
} from "@/lib/automations/guard";
import { serverTimeZone } from "@/lib/automations/rules";
import { readClaudeState } from "@/lib/claude-state";
import { getDb, queries, type Session } from "@/lib/db";
import { inFullAccess, planGoal, setRefusal } from "@/lib/goals/rules";
import { goalStore } from "@/lib/goals/store";
import { GOAL_REFUSALS, type GoalResponse } from "@/lib/goals/types";

export const dynamic = "force-dynamic";

const sessionOf = (id: string) =>
  (queries.getSession(getDb()).get(id) as Session | undefined) ?? null;

// GET /api/goals?sessionId=<id> - the chat's newest goal unless closed
// (GoalResponse). The owner's page only. Labs' Automations and goals, on
// the hub only
export async function GET(request: Request) {
  const refuse = ownerGuard(request, "read");
  if (refuse) return refuse;
  const sessionId = new URL(request.url).searchParams.get("sessionId") ?? "";
  if (!/^[\w-]{1,64}$/.test(sessionId))
    return refusalJson({
      status: 400,
      code: "bad_body",
      error: GOAL_REFUSALS.badBody,
    });
  try {
    const body: GoalResponse = {
      goal: goalStore().forSession(sessionId),
      timeZone: serverTimeZone(),
    };
    return autoJson(body);
  } catch (error) {
    return failed(error, "goals");
  }
}

// POST /api/goals - { sessionId, text, maxTurns (1-50), maxMinutes
// (5-480), usageCeiling (10-95) }. The owner's page only, for a Claude
// chat on this server that isn't in Full access and has no goal yet. The
// server loop sends its first turn once the chat is idle
export async function POST(request: Request) {
  const refuse = ownerGuard(request, "write");
  if (refuse) return refuse;
  const read = await jsonBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    const plan = planGoal(read.body);
    if (!plan.ok) return refusalJson(plan.refusal);
    const session = sessionOf(plan.fields.sessionId);
    const store = goalStore();
    const claude = (session?.agent_type || "claude") === "claude";
    const refusal = setRefusal({
      exists: !!session,
      claude,
      fullAccess:
        !!session &&
        inFullAccess(session, claude ? readClaudeState(session.id).mode : null),
      ended:
        !!session &&
        (!!session.settled_at || !!session.paused_at || !!session.moved_to),
      hasGoal: !!store.liveFor(plan.fields.sessionId),
    });
    if (refusal) return refusalJson(refusal);
    const goal = store.insert(plan.fields);
    if (!goal)
      return refusalJson({
        status: 409,
        code: "has_goal",
        error: GOAL_REFUSALS.hasGoal,
      });
    return autoJson({ goal }, 201);
  } catch (error) {
    return failed(error, "goals");
  }
}
