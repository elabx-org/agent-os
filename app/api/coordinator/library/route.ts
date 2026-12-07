import {
  coordFailed,
  coordGuard,
  coordJson,
  refusalJson,
} from "@/lib/coordinator/guard";
import { libraryList } from "@/lib/coordinator/library-server";
import { COORD_REFUSALS } from "@/lib/coordinator/types";
import { isUserPageRequest } from "@/lib/user-proof";

export const dynamic = "force-dynamic";

// GET /api/coordinator/library - the Library (LibraryResponse): every file
// the plans' workers delivered, newest version of each, and the files kept
// by runs their worker chats here started (Labs' Runs on), newest first.
// The owner's page only, with its proof, as the delivered files' download
// route: a chat is refused, and with the flag off or on a linked machine it
// is a 404. Read-only; paths are the worker-folder-relative ones GET
// /api/coordinator/[id] already shows, never one on this server
export async function GET(request: Request) {
  const guard = coordGuard(request, "read");
  if ("refuse" in guard) return guard.refuse;
  if (guard.actor.kind !== "owner")
    return refusalJson({
      status: 403,
      code: "owner_only",
      error: COORD_REFUSALS.ownerOnly,
    });
  if (!isUserPageRequest(request))
    return coordJson({ error: "user_only", reason: "no_proof" }, 403);
  try {
    return coordJson(await libraryList());
  } catch (error) {
    return coordFailed(error);
  }
}
