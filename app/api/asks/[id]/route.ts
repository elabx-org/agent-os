import { jsonBody } from "@/lib/automations/guard";
import { ownerAsk } from "@/lib/asks/compare";
import {
  deleteAsk,
  pickAnswer,
  revealNames,
  stopAsk,
  type AskActionResult,
} from "@/lib/asks/engine";
import { askGuard, askJson, failed, kindIsOn } from "@/lib/asks/guard";
import { kickAsks, realAskDeps } from "@/lib/asks/server";
import { askStore } from "@/lib/asks/store";
import {
  ASK_ID,
  ASK_WORDS,
  COMPARE_WORDS,
  type AskRun,
} from "@/lib/asks/types";
import { sessionExists } from "@/lib/pipelines/agent-session";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const notFound = () =>
  askJson({ error: ASK_WORDS.notFound, code: "not_found" }, 404);

/** The run, while its Labs flag is on */
function runOf(id: string): AskRun | null {
  const run = askStore().get(id);
  return run && kindIsOn(run.kind) ? run : null;
}

const answer = (result: AskActionResult) =>
  result.ok
    ? askJson({
        ask: result.run
          ? ownerAsk(result.run, sessionExists, Date.now())
          : null,
      })
    : askJson({ error: result.error }, result.status);

// GET /api/asks/[id] - one research run or comparison ({ ask }), a
// comparison blinded until its names are shown. The owner's page only
export async function GET(request: Request, { params }: Context) {
  const refuse = askGuard(request, "read");
  if (refuse) return refuse;
  const { id } = await params;
  if (!ASK_ID.test(id)) return notFound();
  try {
    const run = runOf(id);
    return run
      ? askJson({ ask: ownerAsk(run, sessionExists, Date.now()) })
      : notFound();
  } catch (error) {
    return failed(error);
  }
}

// POST /api/asks/[id] - { action: "stop" }: its chats end and it is over.
// A comparison that is over also takes { action: "pick", answer: <the
// position shown, 0-based> } and { action: "reveal" } (the names without
// a pick), each once. The owner alone
export async function POST(request: Request, { params }: Context) {
  const refuse = askGuard(request, "write");
  if (refuse) return refuse;
  const { id } = await params;
  if (!ASK_ID.test(id)) return notFound();
  const read = await jsonBody(request);
  if ("refuse" in read) return read.refuse;
  const body = (read.body ?? {}) as { action?: unknown; answer?: unknown };
  try {
    const run = runOf(id);
    if (!run) return notFound();
    const deps = realAskDeps();
    if (body.action === "stop") {
      const result = await stopAsk(id, deps);
      if (result.ok) kickAsks();
      return answer(result);
    }
    if (run.kind === "compare" && body.action === "pick")
      return answer(pickAnswer(id, body.answer, deps));
    if (run.kind === "compare" && body.action === "reveal")
      return answer(revealNames(id, deps));
    const words = run.kind === "compare" ? COMPARE_WORDS : ASK_WORDS;
    return askJson({ error: words.action, code: "action" }, 400);
  } catch (error) {
    return failed(error);
  }
}

// DELETE /api/asks/[id] - a run that is over: its row and its folder go.
// The owner alone
export async function DELETE(request: Request, { params }: Context) {
  const refuse = askGuard(request, "write");
  if (refuse) return refuse;
  const { id } = await params;
  if (!ASK_ID.test(id)) return notFound();
  try {
    if (!runOf(id)) return notFound();
    const result = await deleteAsk(id, realAskDeps());
    if (!result.ok) return askJson({ error: result.error }, result.status);
    return askJson({ ok: true });
  } catch (error) {
    return failed(error);
  }
}
