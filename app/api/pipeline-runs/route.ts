import {
  answer,
  pipelineCaller,
  readBody,
  refusedAnswer,
} from "@/lib/pipelines/guard";
import {
  startAgain,
  startAgainFrom,
  startChat,
  startHome,
  startOwner,
} from "@/lib/pipelines/hub";
import { BODY_MAX } from "@/lib/pipelines/types";
import { context } from "@/lib/runs/server";

export const dynamic = "force-dynamic";

// POST /api/pipeline-runs - starts a saved pipeline; answers { run } (a
// RunView, read further through /api/runs and each step's /api/commands).
// The owner: { project, file, hash } after their confirmation showed every
// step (running it approves that version), or { again: "pl_…", hash } for
// the same stored version once more. A chat: { file } (a file name or the
// pipeline's name), only for a version the owner approved or one this chat
// saved, and only where it may already run commands. The owner only, never
// a chat: { again, hash, from } runs a failed or stopped run again from the
// step it stopped at, in the copy of the code it left behind; { home,
// project, projectName, file, hash, text } starts a pipeline of a project
// that lives only on a linked machine (the exact text the owner was shown)
export async function POST(request: Request) {
  const who = pipelineCaller(request, { write: true });
  if ("no" in who) return who.no;
  const read = await readBody(request, BODY_MAX);
  if ("no" in read) return read.no;
  const { body } = read;
  try {
    const ctx = context();
    if (!("session" in who) && body.home !== undefined) {
      return answer({
        run: startHome(
          {
            home: body.home,
            project: body.project,
            projectName: body.projectName,
            file: body.file,
            hash: body.hash,
            text: body.text,
          },
          ctx
        ),
      });
    }
    if (
      !("session" in who) &&
      body.again !== undefined &&
      body.from !== undefined
    ) {
      return answer({
        run: await startAgainFrom(
          { again: body.again, hash: body.hash, from: body.from },
          ctx
        ),
      });
    }
    const run =
      "session" in who
        ? startChat(who.session, { file: body.file }, ctx)
        : body.again !== undefined
          ? startAgain({ again: body.again, hash: body.hash }, ctx)
          : startOwner(
              { project: body.project, file: body.file, hash: body.hash },
              ctx
            );
    return answer({ run });
  } catch (error) {
    return refusedAnswer(error);
  }
}
