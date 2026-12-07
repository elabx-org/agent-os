import { pullsFailed, pullsGuard, pullsJson } from "@/lib/pulls/guard";
import { isParamError, readRepoNumber } from "@/lib/pulls/params";
import { pullPipelines } from "@/lib/pulls/run-checks";
import { knownSlugs } from "@/lib/pulls/server";

export const dynamic = "force-dynamic";

// GET /api/pulls/pipelines?repo=&number= - the saved, approved pipelines
// "Run checks" can start for this pull request, and the last pick per
// project (PullPipelinesResponse). The owner's page only
export async function GET(request: Request) {
  const refused = pullsGuard(request);
  if (refused) return refused;
  try {
    const params = new URL(request.url).searchParams;
    const asked = readRepoNumber(params, await knownSlugs());
    if (isParamError(asked)) {
      return pullsJson({ error: asked.error }, asked.status);
    }
    return pullsJson(await pullPipelines(asked.slug, asked.n));
  } catch (error) {
    return pullsFailed(error);
  }
}
