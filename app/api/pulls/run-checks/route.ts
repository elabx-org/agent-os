import { pipelineCaller } from "@/lib/pipelines/guard";
import {
  pullsFailed,
  pullsOnly,
  pullsJson,
  pullsWriteGuard,
  WRITE_BODY_MAX,
} from "@/lib/pulls/guard";
import { isParamError, readRunChecksBody } from "@/lib/pulls/params";
import { runChecks } from "@/lib/pulls/run-checks";
import { knownSlugs } from "@/lib/pulls/server";
import { ownerApproved } from "@/lib/owner-approval/gate";

export const dynamic = "force-dynamic";

// POST /api/pulls/run-checks - starts one of the project's saved, approved
// pipelines on the pull request's head commit, as a clean checkout on the
// pipeline's machine (RunChecksResult). Writes nothing to GitHub. The
// owner's page only, with the owner's proof, and the same checks as
// starting a pipeline run from the owner's page (pipelineCaller); never a
// chat, never a fork's code
async function handlePost(request: Request) {
  const refused = pullsWriteGuard(request, { signIn: false });
  if (refused) return refused;
  const who = pipelineCaller(request, { write: true, userOnly: true });
  if ("no" in who) return who.no;
  try {
    const text = await request.text();
    if (text.length > WRITE_BODY_MAX) {
      return pullsJson({ error: "Too large" }, 413);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return pullsJson({ error: "Not JSON" }, 400);
    }
    const body = readRunChecksBody(raw);
    if (isParamError(body)) {
      return pullsJson({ error: body.error }, body.status);
    }
    const answer = await runChecks(body, await knownSlugs());
    return pullsJson(answer.body, answer.status);
  } catch (error) {
    return pullsFailed(error);
  }
}

// Any other method: 404 with the flag off, as for a path that isn't there
const otherMethod = pullsOnly("POST");
export const GET = otherMethod;
export const PUT = otherMethod;
export const PATCH = otherMethod;
export const DELETE = otherMethod;
export const OPTIONS = otherMethod;

export const POST = ownerApproved(handlePost);
