import { pipelineCaller, answer, refusedAnswer } from "@/lib/pipelines/guard";
import { stopRun } from "@/lib/pipelines/hub";
import { context } from "@/lib/runs/server";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

// DELETE /api/pipeline-runs/[id] - stops a pipeline run: the step in flight
// stops and the rest don't run. A chat only its own
export async function DELETE(request: Request, { params }: Context) {
  const who = pipelineCaller(request, { write: true });
  if ("no" in who) return who.no;
  const { id } = await params;
  try {
    const run = await stopRun(
      id,
      "session" in who ? who.session : undefined,
      context()
    );
    return answer({ run });
  } catch (error) {
    return refusedAnswer(error);
  }
}
