import {
  coordFailed,
  coordGuard,
  coordJson,
  refusalJson,
} from "@/lib/coordinator/guard";
import { coordStore } from "@/lib/coordinator/store";
import { removeKeptWorktree } from "@/lib/coordinator/worktrees";
import { COORD_REFUSALS } from "@/lib/coordinator/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ wtId: string }> };

// DELETE /api/coordinator/worktrees/[wtId] - the owner's Remove of a kept
// worktree: its folder goes, with any uncommitted changes in it; its branch
// stays when it holds commits that aren't merged. The owner's page only,
// with its fresh proof: a chat is refused. Only a kept one: a worktree
// whose plan still exists goes with the plan
export async function DELETE(request: Request, { params }: Params) {
  const guard = coordGuard(request, "owner");
  if ("refuse" in guard) return guard.refuse;
  const { wtId } = await params;
  try {
    const store = coordStore();
    const w = /^cwt_[0-9a-f]{12}$/.test(wtId) ? store.worktree(wtId) : null;
    if (!w || w.state !== "kept")
      return refusalJson({
        status: 404,
        code: "worktree_gone",
        error: COORD_REFUSALS.worktreeGone,
      });
    const done = await removeKeptWorktree(store, w);
    return coordJson({ ok: true, branchKept: done.branchKept });
  } catch (error) {
    return coordFailed(error);
  }
}
