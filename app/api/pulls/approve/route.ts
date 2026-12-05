import {
  pullsFailed,
  pullsOnly,
  pullsJson,
  pullsWriteGuard,
  WRITE_BODY_MAX,
} from "@/lib/pulls/guard";
import { isParamError, readApproveBody } from "@/lib/pulls/params";
import { knownSlugs } from "@/lib/pulls/server";
import { approvePull } from "@/lib/pulls/write";
import { ownerApproved } from "@/lib/owner-approval/gate";

export const dynamic = "force-dynamic";

// POST /api/pulls/approve - an approving review pinned to the commit the
// sheet showed (PullWriteResult). One of the two writes AgentOS makes to
// GitHub. The owner's page only, on the hub, with the owner's proof:
// refused before any gh or git call otherwise. The server reads the pull
// request again and refuses if it isn't what the sheet showed
async function handlePost(request: Request) {
  const refused = pullsWriteGuard(request);
  if (refused) return refused;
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
    const body = readApproveBody(raw);
    if (isParamError(body)) {
      return pullsJson({ error: body.error }, body.status);
    }
    const answer = await approvePull(body, await knownSlugs());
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
