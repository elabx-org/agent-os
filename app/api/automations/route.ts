import {
  autoJson,
  failed,
  jsonBody,
  ownerGuard,
  refusalJson,
} from "@/lib/automations/guard";
import {
  nextRunAfter,
  planCreate,
  serverTimeZone,
  startsLeft,
} from "@/lib/automations/rules";
import { checkWhere } from "@/lib/automations/server";
import { automationStore } from "@/lib/automations/store";
import {
  AUTO_REFUSALS,
  AUTOMATIONS_MAX,
  type AutomationsResponse,
} from "@/lib/automations/types";

export const dynamic = "force-dynamic";

const WEEK_MS = 7 * 24 * 3600_000;

// GET /api/automations - every automation, the server's timezone, the
// week's numbers and the starts left this hour (AutomationsResponse). The
// owner's page only. Labs' Automations and goals, on the hub only
export async function GET(request: Request) {
  const refuse = ownerGuard(request, "read");
  if (refuse) return refuse;
  try {
    const store = automationStore();
    const now = Date.now();
    const week = store.runsSince(now - WEEK_MS);
    const body: AutomationsResponse = {
      automations: store.list(now),
      timeZone: serverTimeZone(),
      week: {
        started: week.filter((r) => r.state === "started").length,
        failed: week.filter((r) => r.state === "failed").length,
        skipped: week.filter((r) => r.state === "skipped").length,
      },
      startsLeft: startsLeft(
        week.filter((r) => r.startedAt > now - 3600_000),
        now
      ),
    };
    return autoJson(body);
  } catch (error) {
    return failed(error, "automations");
  }
}

// POST /api/automations - { name, prompt, target?, projectId, projectName?,
// schedule, permission?, notify?, enabled? }. notify: never | failed
// (default) | finished | something. The owner's page only. Never Full
// access; a linked machine's run always asks first. Saved on unless
// enabled: false
export async function POST(request: Request) {
  const refuse = ownerGuard(request, "write");
  if (refuse) return refuse;
  const read = await jsonBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    const plan = planCreate(read.body);
    if (!plan.ok) return refusalJson(plan.refusal);
    const where = checkWhere(plan.fields);
    if (!where.ok)
      return refusalJson({ status: 400, code: where.code, error: where.error });
    const store = automationStore();
    if (store.count() >= AUTOMATIONS_MAX)
      return refusalJson({
        status: 409,
        code: "too_many",
        error: AUTO_REFUSALS.tooMany,
      });
    const now = Date.now();
    const fields = { ...plan.fields, projectName: where.projectName };
    const automation = store.insert(
      fields,
      nextRunAfter(fields.schedule, now, serverTimeZone()),
      now
    );
    return autoJson({ automation }, 201);
  } catch (error) {
    return failed(error, "automations");
  }
}
