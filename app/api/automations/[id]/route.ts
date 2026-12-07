import {
  autoJson,
  failed,
  isAutomationId,
  jsonBody,
  ownerGuard,
  refusalJson,
} from "@/lib/automations/guard";
import {
  nextRunAfter,
  planUpdate,
  serverTimeZone,
} from "@/lib/automations/rules";
import { checkWhere } from "@/lib/automations/server";
import { automationStore } from "@/lib/automations/store";
import {
  AUTO_REFUSALS,
  type AutomationResponse,
} from "@/lib/automations/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const gone = () =>
  refusalJson({ status: 404, code: "gone", error: AUTO_REFUSALS.gone });

// GET /api/automations/[id] - one automation and its runs, newest first
// (AutomationResponse). The owner's page only
export async function GET(request: Request, { params }: Params) {
  const refuse = ownerGuard(request, "read");
  if (refuse) return refuse;
  const { id } = await params;
  if (!isAutomationId(id)) return gone();
  try {
    const store = automationStore();
    const automation = store.get(id);
    if (!automation) return gone();
    const body: AutomationResponse = {
      automation,
      runs: store.runs(id),
      timeZone: serverTimeZone(),
    };
    return autoJson(body);
  } catch (error) {
    return failed(error, "automations");
  }
}

// PATCH /api/automations/[id] - any of { name, prompt, target, projectId,
// projectName, schedule, permission, notify, enabled }. The owner's page only.
// Turning it on (or changing when) sets its next slot afresh and forgets
// its failures; Full access is refused as on create
export async function PATCH(request: Request, { params }: Params) {
  const refuse = ownerGuard(request, "write");
  if (refuse) return refuse;
  const { id } = await params;
  if (!isAutomationId(id)) return gone();
  const read = await jsonBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    const store = automationStore();
    const current = store.get(id);
    if (!current) return gone();
    const plan = planUpdate(current, read.body);
    if (!plan.ok) return refusalJson(plan.refusal);
    const changes = plan.changes;
    if (
      changes.target !== undefined ||
      changes.projectId !== undefined ||
      changes.projectName !== undefined
    ) {
      const where = checkWhere({
        target: changes.target ?? current.target,
        projectId: changes.projectId ?? current.projectId ?? "",
        projectName:
          changes.projectName !== undefined
            ? changes.projectName
            : current.projectName,
      });
      if (!where.ok)
        return refusalJson({
          status: 400,
          code: where.code,
          error: where.error,
        });
      changes.projectName = where.projectName;
    }
    const now = Date.now();
    const enabled = changes.enabled ?? current.enabled;
    const schedule = changes.schedule ?? current.schedule;
    const timing =
      changes.enabled !== undefined || changes.schedule !== undefined;
    const next = timing
      ? {
          nextRunAt: enabled
            ? nextRunAfter(schedule, now, serverTimeZone())
            : null,
        }
      : null;
    const automation = store.update(id, changes, next, now);
    return automation ? autoJson({ automation }) : gone();
  } catch (error) {
    return failed(error, "automations");
  }
}

// DELETE /api/automations/[id] - it and its runs; the chats it started
// stay. The owner's page only
export async function DELETE(request: Request, { params }: Params) {
  const refuse = ownerGuard(request, "write");
  if (refuse) return refuse;
  const { id } = await params;
  if (!isAutomationId(id)) return gone();
  try {
    return automationStore().remove(id) ? autoJson({ deleted: true }) : gone();
  } catch (error) {
    return failed(error, "automations");
  }
}
