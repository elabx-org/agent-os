import { pullsFailed, pullsGuard, pullsJson } from "@/lib/pulls/guard";
import {
  isParamError,
  readCheckName,
  readRepoNumber,
} from "@/lib/pulls/params";
import { knownSlugs, pullCheck } from "@/lib/pulls/server";

export const dynamic = "force-dynamic";

// GET /api/pulls/check?repo=&number=&name= - one GitHub check on the pull
// request's head commit, with the end of its log (PullCheckResponse). The
// owner's page only, and only a repository of this server's projects
export async function GET(request: Request) {
  const refused = pullsGuard(request);
  if (refused) return refused;
  try {
    const params = new URL(request.url).searchParams;
    const name = readCheckName(params);
    if (isParamError(name)) {
      return pullsJson({ error: name.error }, name.status);
    }
    const asked = readRepoNumber(params, await knownSlugs());
    if (isParamError(asked)) {
      return pullsJson({ error: asked.error }, asked.status);
    }
    return pullsJson(await pullCheck(asked.slug, asked.n, name));
  } catch (error) {
    return pullsFailed(error);
  }
}
