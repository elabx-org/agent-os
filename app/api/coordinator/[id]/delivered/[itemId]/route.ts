import {
  coordFailed,
  coordGuard,
  coordJson,
  isPlanId,
  refusalJson,
} from "@/lib/coordinator/guard";
import { coordStore } from "@/lib/coordinator/store";
import { COORD_REFUSALS } from "@/lib/coordinator/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; itemId: string }> };

const isItemId = (id: string) => /^dlv_[0-9a-f]{12}$/.test(id);

// DELETE /api/coordinator/[id]/delivered/[itemId] - removes a delivered
// item, every version of it, named by any of its versions' ids. The
// owner's page only: a chat (the coordinator or a worker) is refused
export async function DELETE(request: Request, { params }: Params) {
  const guard = coordGuard(request, "owner");
  if ("refuse" in guard) return guard.refuse;
  const { id, itemId } = await params;
  try {
    const store = coordStore();
    if (!isPlanId(id) || !store.get(id))
      return refusalJson({
        status: 404,
        code: "gone",
        error: COORD_REFUSALS.gone,
      });
    if (!isItemId(itemId) || !store.removeDelivered(id, itemId))
      return refusalJson({
        status: 404,
        code: "item_gone",
        error: COORD_REFUSALS.itemGone,
      });
    return coordJson({ ok: true });
  } catch (error) {
    return coordFailed(error);
  }
}
