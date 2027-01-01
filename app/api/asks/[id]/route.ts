import { jsonBody } from "@/lib/automations/guard";
import { deleteAsk, stopAsk } from "@/lib/asks/engine";
import { askGuard, askJson, failed } from "@/lib/asks/guard";
import { kickAsks, realAskDeps } from "@/lib/asks/server";
import { askStore } from "@/lib/asks/store";
import { ASK_ID, ASK_WORDS } from "@/lib/asks/types";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const notFound = () =>
  askJson({ error: ASK_WORDS.notFound, code: "not_found" }, 404);

// GET /api/asks/[id] - one research run ({ ask }). The owner's page only
export async function GET(request: Request, { params }: Context) {
  const refuse = askGuard(request, "read");
  if (refuse) return refuse;
  const { id } = await params;
  if (!ASK_ID.test(id)) return notFound();
  try {
    const ask = askStore().get(id);
    return ask ? askJson({ ask }) : notFound();
  } catch (error) {
    return failed(error);
  }
}

// POST /api/asks/[id] - { action: "stop" }: its chat ends and it is over.
// The owner alone
export async function POST(request: Request, { params }: Context) {
  const refuse = askGuard(request, "write");
  if (refuse) return refuse;
  const { id } = await params;
  if (!ASK_ID.test(id)) return notFound();
  const read = await jsonBody(request);
  if ("refuse" in read) return read.refuse;
  const action = (read.body as { action?: unknown } | null)?.action;
  if (action !== "stop")
    return askJson({ error: ASK_WORDS.action, code: "action" }, 400);
  try {
    const result = await stopAsk(id, realAskDeps());
    if (!result.ok) return askJson({ error: result.error }, result.status);
    kickAsks();
    return askJson({ ask: result.run });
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
    const result = await deleteAsk(id, realAskDeps());
    if (!result.ok) return askJson({ error: result.error }, result.status);
    return askJson({ ok: true });
  } catch (error) {
    return failed(error);
  }
}
