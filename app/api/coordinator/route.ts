import {
  coordBody,
  coordFailed,
  coordGuard,
  coordJson,
  refusalJson,
} from "@/lib/coordinator/guard";
import { planCreate } from "@/lib/coordinator/rules";
import { coordinatorChat, machinesAllowed } from "@/lib/coordinator/server";
import { coordStore } from "@/lib/coordinator/store";
import {
  COORD_REFUSALS,
  LIVE_PLANS_MAX,
  type PlansResponse,
} from "@/lib/coordinator/types";

export const dynamic = "force-dynamic";

// GET /api/coordinator[?sessionId=<id>] - plans, newest first
// (PlansResponse). The owner's page reads every plan; a chat only its own.
// Labs' Coordinator chats only, on the hub only
export async function GET(request: Request) {
  const guard = coordGuard(request, "read");
  if ("refuse" in guard) return guard.refuse;
  try {
    const asked = new URL(request.url).searchParams.get("sessionId");
    const { actor } = guard;
    let sessionId: string | undefined;
    if (actor.kind === "agent") {
      if (!actor.sessionId) return coordJson({ plans: [] });
      sessionId = actor.sessionId;
    } else if (asked) {
      if (!/^[\w-]{1,64}$/.test(asked))
        return refusalJson({
          status: 400,
          code: "bad_body",
          error: COORD_REFUSALS.badBody,
        });
      sessionId = asked;
    }
    const body: PlansResponse = { plans: coordStore().list(sessionId) };
    return coordJson(body);
  } catch (error) {
    return coordFailed(error);
  }
}

// POST /api/coordinator - { title, tasks: [{ title, text?, machine?,
// after? }], sessionId?, slots? }: the coordinator chat's plan. A chat makes
// its own (as the tool plan_work); the owner names the chat and may set
// slots. When the chat has a running plan with nothing in flight its tasks
// are replaced; with a worker still working or waiting, refused. Workers
// start from the server loop, each asking the owner first
export async function POST(request: Request) {
  const guard = coordGuard(request, "write");
  if ("refuse" in guard) return guard.refuse;
  const read = await coordBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    const plan = planCreate(read.body, guard.actor);
    if (!plan.ok) return refusalJson(plan.refusal);
    const chat = coordinatorChat(plan.value.sessionId);
    if (!chat)
      return refusalJson({
        status: 400,
        code: "no_chat",
        error: COORD_REFUSALS.noChat,
      });
    if (!machinesAllowed(plan.value.tasks.map((t) => t.machine)))
      return refusalJson({
        status: 400,
        code: "machine",
        error: COORD_REFUSALS.machine,
      });
    const store = coordStore();
    const running = store.runningFor(plan.value.sessionId);
    if (running) {
      if (!store.replace(running.id, plan.value.title, plan.value.tasks))
        return refusalJson({
          status: 409,
          code: "in_flight",
          error: COORD_REFUSALS.inFlight,
        });
      return coordJson({ plan: store.get(running.id), replaced: true });
    }
    if (store.countRunning() >= LIVE_PLANS_MAX)
      return refusalJson({
        status: 409,
        code: "too_many_plans",
        error: COORD_REFUSALS.tooManyPlans,
      });
    const made = store.insert(plan.value, chat.projectId);
    return coordJson({ plan: made, replaced: false }, 201);
  } catch (error) {
    return coordFailed(error);
  }
}
