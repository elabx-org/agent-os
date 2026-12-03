import { pullsFailed, pullsGuard, pullsJson } from "@/lib/pulls/guard";
import { isParamError, readRepoNumber } from "@/lib/pulls/params";
import { knownSlugs, pullView } from "@/lib/pulls/server";

export const dynamic = "force-dynamic";

// GET /api/pulls/view?repo=&number= - one pull request in full (PullViewResponse).
// The owner's page only, and only a repository of this server's projects
export async function GET(request: Request) {
  const refused = pullsGuard(request);
  if (refused) return refused;
  try {
    const params = new URL(request.url).searchParams;
    const asked = readRepoNumber(params, await knownSlugs());
    if (isParamError(asked)) {
      return pullsJson({ error: asked.error }, asked.status);
    }
    return pullsJson(await pullView(asked.slug, asked.n));
  } catch (error) {
    return pullsFailed(error);
  }
}
