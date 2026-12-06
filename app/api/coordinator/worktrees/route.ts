import {
  coordFailed,
  coordGuard,
  coordJson,
  refusalJson,
} from "@/lib/coordinator/guard";
import { coordStore } from "@/lib/coordinator/store";
import {
  COORD_REFUSALS,
  type KeptWorktreesResponse,
} from "@/lib/coordinator/types";

export const dynamic = "force-dynamic";

// GET /api/coordinator/worktrees[?sessionId=<coordinator chat>] - the
// worktrees kept after their plans were deleted, because they held work
// (KeptWorktreesResponse). The owner's page only: a chat is refused
export async function GET(request: Request) {
  const guard = coordGuard(request, "read");
  if ("refuse" in guard) return guard.refuse;
  if (guard.actor.kind !== "owner")
    return refusalJson({
      status: 403,
      code: "owner_only",
      error: COORD_REFUSALS.ownerOnly,
    });
  try {
    const asked = new URL(request.url).searchParams.get("sessionId");
    if (asked !== null && !/^[\w-]{1,64}$/.test(asked))
      return refusalJson({
        status: 400,
        code: "bad_body",
        error: COORD_REFUSALS.badBody,
      });
    const body: KeptWorktreesResponse = {
      worktrees: coordStore().keptWorktrees(asked ?? undefined),
    };
    return coordJson(body);
  } catch (error) {
    return coordFailed(error);
  }
}
