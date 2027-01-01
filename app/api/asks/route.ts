import { jsonBody } from "@/lib/automations/guard";
import { createAsk } from "@/lib/asks/engine";
import { askGuard, askJson, failed, refusalJson } from "@/lib/asks/guard";
import { parseNewAsk } from "@/lib/asks/rules";
import { kickAsks, realAskDeps } from "@/lib/asks/server";
import { askStore } from "@/lib/asks/store";

export const dynamic = "force-dynamic";

// GET /api/asks - every research run, newest first ({ asks: AskRun[] }).
// The owner's page only. Labs' Research, on the hub only
export async function GET(request: Request) {
  const refuse = askGuard(request, "read");
  if (refuse) return refuse;
  try {
    return askJson({ asks: askStore().list(200) });
  } catch (error) {
    return failed(error);
  }
}

// POST /api/asks - { kind: "research", question, depth: quick | thorough }.
// The owner alone (their proof); a chat's call is refused. It is queued and
// its chat starts on this server as soon as fewer than 2 are going
export async function POST(request: Request) {
  const refuse = askGuard(request, "write");
  if (refuse) return refuse;
  const read = await jsonBody(request);
  if ("refuse" in read) return read.refuse;
  const plan = parseNewAsk(read.body);
  if (!plan.ok) return refusalJson(plan.refusal);
  try {
    const ask = createAsk(plan.ask, realAskDeps());
    kickAsks();
    return askJson({ ask }, 201);
  } catch (error) {
    return failed(error);
  }
}
