import {
  pullsFailed,
  pullsOnly,
  pullsJson,
  pullsWriteGuard,
} from "@/lib/pulls/guard";
import { isParamError, readThreadBody } from "@/lib/pulls/params";
import { knownSlugs } from "@/lib/pulls/server";
import { replyProblem, threadRefusedLine } from "@/lib/pulls/thread-rules";
import { THREAD_BODY_MAX } from "@/lib/pulls/types";
import { threadWrite } from "@/lib/pulls/write";
import { ownerApproved } from "@/lib/owner-approval/gate";

export const dynamic = "force-dynamic";

// POST /api/pulls/thread - a reply, resolve or reopen on one review thread
// (PullThreadResult), in the owner's name on GitHub. The owner's page
// only, on the hub, with the owner's proof and sign-in: refused before any
// gh or git call otherwise. With phone approval on, the phone is shown the
// exact reply first (pull.reply, pull.resolve, pull.unresolve). The server
// reads the threads again and refuses if the thread isn't what the page
// showed
async function handlePost(request: Request) {
  const refused = pullsWriteGuard(request, { max: THREAD_BODY_MAX });
  if (refused) return refused;
  try {
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > THREAD_BODY_MAX) {
      return pullsJson({ error: "Too large" }, 413);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return pullsJson({ error: "Not JSON" }, 400);
    }
    const body = readThreadBody(raw);
    if (isParamError(body)) {
      return pullsJson({ error: body.error }, body.status);
    }
    if (body.action === "reply") {
      const problem = replyProblem(body.text);
      if (problem)
        return pullsJson(
          {
            state: "refused",
            action: body.action,
            reason: problem,
            line: threadRefusedLine(problem),
            sent: false,
          },
          400
        );
    }
    const answer = await threadWrite(body, await knownSlugs());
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
