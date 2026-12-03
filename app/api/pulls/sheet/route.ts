import {
  notOverLink,
  pullsFailed,
  pullsGuard,
  pullsJson,
  pullsOnly,
} from "@/lib/pulls/guard";
import { isParamError, readRepoNumber } from "@/lib/pulls/params";
import { knownSlugs, repoSource } from "@/lib/pulls/server";
import { prepareSheet } from "@/lib/pulls/sheet";

export const dynamic = "force-dynamic";

// GET /api/pulls/sheet?repo=&number=&action=approve|merge - the confirm
// sheet (PullSheetResponse), read fresh from GitHub. Reads only; the owner's
// page only, and only a repository of this server's projects
export async function GET(request: Request) {
  const refused = pullsGuard(request);
  if (refused) return refused;
  // The sheet leads to a write: nothing that came over the link either
  const viaLink = notOverLink(request);
  if (viaLink) return viaLink;
  try {
    const params = new URL(request.url).searchParams;
    const asked = readRepoNumber(params, await knownSlugs());
    if (isParamError(asked)) {
      return pullsJson({ error: asked.error }, asked.status);
    }
    const action = params.get("action");
    if (action !== "approve" && action !== "merge") {
      return pullsJson({ error: "Not an action" }, 400);
    }
    return pullsJson(
      await prepareSheet(
        asked.slug,
        asked.n,
        action,
        await repoSource(asked.slug)
      )
    );
  } catch (error) {
    return pullsFailed(error);
  }
}

// Any other method: 404 with the flag off, as for a path that isn't there
const otherMethod = pullsOnly("GET");
export const POST = otherMethod;
export const PUT = otherMethod;
export const PATCH = otherMethod;
export const DELETE = otherMethod;
export const OPTIONS = otherMethod;
