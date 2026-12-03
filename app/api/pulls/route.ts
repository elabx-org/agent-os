import { pullsFailed, pullsGuard, pullsJson } from "@/lib/pulls/guard";
import { listPulls } from "@/lib/pulls/server";

export const dynamic = "force-dynamic";

// GET /api/pulls[?fresh=1] - the open pull requests of every GitHub
// repository behind this server's projects (PullsResponse). The owner's
// page only, while the Labs flag is on. Not on the link's lists
// (lib/link/agent-routes.ts). fresh=1 reads GitHub again when the list is
// older than 15s
export async function GET(request: Request) {
  const refused = pullsGuard(request);
  if (refused) return refused;
  const fresh = new URL(request.url).searchParams.get("fresh");
  if (fresh !== null && fresh !== "1") {
    return pullsJson({ error: "fresh is 1 or left out" }, 400);
  }
  try {
    return pullsJson(await listPulls({ fresh: fresh === "1" }));
  } catch (error) {
    return pullsFailed(error);
  }
}
