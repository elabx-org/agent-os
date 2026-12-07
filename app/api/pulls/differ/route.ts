import { pullDiffer } from "@/lib/pulls/differ-read";
import { pullsFailed, pullsGuard, pullsJson } from "@/lib/pulls/guard";
import { isParamError, readRepoNumber } from "@/lib/pulls/params";
import { knownSlugs } from "@/lib/pulls/server";

export const dynamic = "force-dynamic";

// GET /api/pulls/differ?repo=&number= - why the local run and GitHub's
// checks on the head commit ended differently, from what both sides
// report (PullDifferResponse). The owner's page only
export async function GET(request: Request) {
  const refused = pullsGuard(request);
  if (refused) return refused;
  try {
    const params = new URL(request.url).searchParams;
    const asked = readRepoNumber(params, await knownSlugs());
    if (isParamError(asked)) {
      return pullsJson({ error: asked.error }, asked.status);
    }
    return pullsJson(await pullDiffer(asked.slug, asked.n));
  } catch (error) {
    return pullsFailed(error);
  }
}
