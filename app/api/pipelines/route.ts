import {
  answer,
  pipelineCaller,
  readBody,
  refusedAnswer,
} from "@/lib/pipelines/guard";
import { listFor, saveChat, saveOwner } from "@/lib/pipelines/hub";
import { BODY_MAX } from "@/lib/pipelines/types";
import { ownerApproved } from "@/lib/owner-approval/gate";

export const dynamic = "force-dynamic";

// GET /api/pipelines?project=<id> - a project's saved pipelines. A chat
// gets its own folder's, whatever it asks, with whether it may start each.
// 404 unless Labs' Runs and Pipelines are on (and this is the hub)
export async function GET(request: Request) {
  const who = pipelineCaller(request);
  if ("no" in who) return who.no;
  try {
    const list =
      "session" in who
        ? listFor({ session: who.session })
        : listFor({
            user: true,
            project: new URL(request.url).searchParams.get("project"),
          });
    return answer(list);
  } catch (error) {
    return refusedAnswer(error);
  }
}

// POST /api/pipelines - a new pipeline file. The owner: { project, def },
// and saving approves that version. A chat: { def, file? } in its own
// folder, recorded as its own (it may run that version itself)
async function handlePost(request: Request) {
  const who = pipelineCaller(request, { write: true });
  if ("no" in who) return who.no;
  const read = await readBody(request, BODY_MAX);
  if ("no" in read) return read.no;
  const { body } = read;
  try {
    const item =
      "session" in who
        ? saveChat(who.session, { def: body.def, newFile: body.file }, false)
        : saveOwner(body.project, { def: body.def }, false);
    return answer({ item });
  } catch (error) {
    return refusedAnswer(error);
  }
}

export const POST = ownerApproved(handlePost);
