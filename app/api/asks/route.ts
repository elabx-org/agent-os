import { jsonBody } from "@/lib/automations/guard";
import { compareChoices, ownerAsk, parseAskBody } from "@/lib/asks/compare";
import { createAsk } from "@/lib/asks/engine";
import {
  askGuard,
  askJson,
  failed,
  kindIsOn,
  refusalJson,
} from "@/lib/asks/guard";
import { kickAsks, realAskDeps } from "@/lib/asks/server";
import { askStore } from "@/lib/asks/store";
import { sessionExists } from "@/lib/pipelines/agent-session";

export const dynamic = "force-dynamic";

// GET /api/asks - every research run and comparison whose Labs flag is on,
// newest first ({ asks }). A comparison is blinded until its names are
// shown (lib/asks/compare.ts compareView). The owner's page only, on the
// hub only
export async function GET(request: Request) {
  const refuse = askGuard(request, "read");
  if (refuse) return refuse;
  try {
    const now = Date.now();
    return askJson({
      asks: askStore()
        .list(200)
        .filter((run) => kindIsOn(run.kind))
        .map((run) => ownerAsk(run, sessionExists, now)),
    });
  } catch (error) {
    return failed(error);
  }
}

// POST /api/asks - { kind: "research", question, depth: quick | thorough }
// or { kind: "compare", question, models: [2 to 4 ids from
// GET /api/asks/models] }. The owner alone (their proof); a chat's call is
// refused. It is queued and its chats start on this server as soon as
// fewer than 2 runs are going
export async function POST(request: Request) {
  const refuse = askGuard(request, "write");
  if (refuse) return refuse;
  const read = await jsonBody(request);
  if ("refuse" in read) return read.refuse;
  const plan = parseAskBody(read.body, compareChoices);
  if (!plan.ok) return refusalJson(plan.refusal);
  if (!kindIsOn(plan.ask.kind)) return askJson({ error: "not_found" }, 404);
  try {
    const ask = createAsk(plan.ask, realAskDeps());
    kickAsks();
    return askJson({ ask: ownerAsk(ask, sessionExists, Date.now()) }, 201);
  } catch (error) {
    return failed(error);
  }
}
