import {
  pullsFailed,
  pullsJson,
  pullsOnly,
  pullsWriteGuard,
  writeSignIn,
  WRITE_BODY_MAX,
} from "@/lib/pulls/guard";
import { switchOff, switchOn } from "@/lib/pulls/autofix";
import { tellOwner } from "@/lib/pulls/autofix-live";
import { isParamError, readAutofixBody } from "@/lib/pulls/params";
import { autofixFacts, knownSlugs, pullView } from "@/lib/pulls/server";
import { slugKey } from "@/lib/pulls/types";
import { ownerApproved } from "@/lib/owner-approval/gate";

export const dynamic = "force-dynamic";

// POST /api/pulls/autofix {repo, number, on} - the owner's switch for
// "Auto-fix failing checks" on one pull request. The owner's page only, on
// the hub, with the owner's proof, as approve and merge: a chat (or anything
// over the link) is refused before anything is read. Turning it on also
// needs the owner signed in, and is refused unless the server offers it for
// the chat it matched; turning it off always works, at once, without
// reading GitHub. Nothing is written to GitHub
async function handlePost(request: Request) {
  const refused = pullsWriteGuard(request, { signIn: false });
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
    const body = readAutofixBody(raw);
    if (isParamError(body)) {
      return pullsJson({ error: body.error }, body.status);
    }
    if (body.on && !writeSignIn()) {
      return pullsJson({ error: "user_only", reason: "sign_in_needed" }, 403);
    }
    const slug = (await knownSlugs()).get(slugKey(body.repo));
    if (!slug) {
      return pullsJson(
        { error: "Not one of your projects' repositories" },
        404
      );
    }
    if (!body.on) {
      switchOff(slug, body.number, Date.now(), tellOwner);
      return pullsJson({ state: "ok", on: false });
    }
    const view = await pullView(slug, body.number);
    if (view.state !== "ok") return pullsJson({ state: view.state }, 502);
    const answer = switchOn(autofixFacts(view.pull, view.prState), Date.now());
    if (!answer.ok) {
      return pullsJson(
        { error: answer.error, autofix: answer.view },
        answer.status
      );
    }
    return pullsJson({ state: "ok", on: true, autofix: answer.view });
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
