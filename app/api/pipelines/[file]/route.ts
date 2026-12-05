import {
  answer,
  pipelineCaller,
  readBody,
  refusedAnswer,
} from "@/lib/pipelines/guard";
import { approve, fullFor, saveChat, saveOwner } from "@/lib/pipelines/hub";
import { BODY_MAX } from "@/lib/pipelines/types";
import { ownerApproved } from "@/lib/owner-approval/gate";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ file: string }> };

// GET /api/pipelines/[file]?project=<id> - one pipeline in full: its text,
// what changed since the owner approved it, its earlier runs. The owner's
// page only
export async function GET(request: Request, { params }: Context) {
  const who = pipelineCaller(request, { userOnly: true });
  if ("no" in who) return who.no;
  const { file } = await params;
  try {
    return answer(
      fullFor(new URL(request.url).searchParams.get("project"), file)
    );
  } catch (error) {
    return refusedAnswer(error);
  }
}

// PUT /api/pipelines/[file] - an edit of the version that was opened. The
// owner: { project, def, baseHash }, and saving approves it. A chat:
// { def, baseHash } in its own folder. 409 { conflict: "changed" } when the
// file is no longer that version
async function handlePut(request: Request, { params }: Context) {
  const who = pipelineCaller(request, { write: true });
  if ("no" in who) return who.no;
  const { file } = await params;
  const read = await readBody(request, BODY_MAX);
  if ("no" in read) return read.no;
  const { body } = read;
  try {
    const input = { def: body.def, file, baseHash: body.baseHash };
    const item =
      "session" in who
        ? saveChat(who.session, input, true)
        : saveOwner(body.project, input, true);
    return answer({ item });
  } catch (error) {
    return refusedAnswer(error);
  }
}

// POST /api/pipelines/[file] { op: "approve", project, hash } - the owner
// approves the version they saw. The owner's page only
async function handlePost(request: Request, { params }: Context) {
  const who = pipelineCaller(request, { write: true, userOnly: true });
  if ("no" in who) return who.no;
  const { file } = await params;
  const read = await readBody(request, BODY_MAX);
  if ("no" in read) return read.no;
  const { body } = read;
  if (body.op !== "approve")
    return answer({ error: "What should happen?" }, 400);
  try {
    return answer({ item: approve(body.project, file, body.hash) });
  } catch (error) {
    return refusedAnswer(error);
  }
}

export const PUT = ownerApproved(handlePut);

export const POST = ownerApproved(handlePost);
