import {
  pipelineCaller,
  answer,
  readBody,
  refusedAnswer,
} from "@/lib/pipelines/guard";
import { answerApprove, stopRun } from "@/lib/pipelines/hub";
import { context } from "@/lib/runs/server";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** An answer to an approve step is a few small fields */
const ANSWER_MAX = 4096;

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

// POST /api/pipeline-runs/[id] - the owner answers a run's approve step:
// { step, answer: "approve" | "reject", file, project }. The owner only,
// never a chat (a chat can't answer its own run's question); with phone
// approval on, an approval asks the owner's phone the way approving a
// pipeline does (lib/owner-approval/actions.ts)
export async function POST(request: Request, { params }: Context) {
  const who = pipelineCaller(request, { write: true, userOnly: true });
  if ("no" in who) return who.no;
  const read = await readBody(request, ANSWER_MAX);
  if ("no" in read) return read.no;
  const { id } = await params;
  const { body } = read;
  try {
    const run = answerApprove(
      id,
      {
        step: body.step,
        answer: body.answer,
        file: body.file,
        project: body.project,
      },
      context()
    );
    return answer({ run });
  } catch (error) {
    return refusedAnswer(error);
  }
}
