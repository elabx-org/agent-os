import { pullsFailed, pullsGuard, pullsJson } from "@/lib/pulls/guard";
import { pullCount } from "@/lib/pulls/server";

export const dynamic = "force-dynamic";

// GET /api/pulls/count - the sidebar's number from the last list
// (PullCountResponse). Never asks GitHub. The owner's page only
export async function GET(request: Request) {
  const refused = pullsGuard(request);
  if (refused) return refused;
  try {
    return pullsJson(pullCount());
  } catch (error) {
    return pullsFailed(error);
  }
}
