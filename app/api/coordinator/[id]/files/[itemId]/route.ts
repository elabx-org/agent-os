import {
  coordBody,
  coordFailed,
  coordGuard,
  coordJson,
  isPlanId,
  refusalJson,
} from "@/lib/coordinator/guard";
import { fileTicket, readCopy, takeFileTicket } from "@/lib/coordinator/files";
import { fileNameOf, fileShowOf } from "@/lib/coordinator/rules";
import { coordStore } from "@/lib/coordinator/store";
import { COORD_REFUSALS } from "@/lib/coordinator/types";
import { isUserPageRequest } from "@/lib/user-proof";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; itemId: string }> };

const isItemId = (id: string) => /^dlv_[0-9a-f]{12}$/.test(id);
/** Text shown in the Work panel: its first 256 KB */
const TEXT_MAX = 256 * 1024;

const SAFE = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
};

/** The version, a file with its copy still kept; or the refusal */
function fileOf(id: string, itemId: string) {
  const store = coordStore();
  if (!isPlanId(id) || !store.get(id))
    return {
      refuse: refusalJson({
        status: 404,
        code: "gone",
        error: COORD_REFUSALS.gone,
      }),
    };
  const row = isItemId(itemId) ? store.deliveredOne(id, itemId) : null;
  if (!row || row.kind !== "file")
    return {
      refuse: refusalJson({
        status: 404,
        code: "item_gone",
        error: COORD_REFUSALS.itemGone,
      }),
    };
  if (!row.keptId)
    return {
      refuse: refusalJson({
        status: 410,
        code: "file_gone",
        error: COORD_REFUSALS.fileGone,
      }),
    };
  return { row: { ...row, keptId: row.keptId } };
}

// POST /api/coordinator/[id]/files/[itemId] - { as: "download" | "view" }:
// a delivered file's version. download: a ticket { url, name, size } the
// page then navigates to; view: a picture (PNG, JPEG, GIF, WebP) as its
// bytes, or text as text/plain (its first 256 KB). The owner's page only,
// with its fresh proof; a chat is refused
export async function POST(request: Request, { params }: Params) {
  const guard = coordGuard(request, "owner");
  if ("refuse" in guard) return guard.refuse;
  const read = await coordBody(request);
  if ("refuse" in read) return read.refuse;
  const { id, itemId } = await params;
  try {
    const hit = fileOf(id, itemId);
    if ("refuse" in hit) return hit.refuse;
    const { row } = hit;
    const as = (read.body as { as?: unknown } | null)?.as;
    const name = fileNameOf(row.ref ?? "");
    if (as === "download") {
      const t = fileTicket(id, itemId);
      return coordJson({
        url: `/api/coordinator/${id}/files/${itemId}?t=${t}&machine=hub`,
        name,
        size: row.size ?? 0,
      });
    }
    if (as !== "view")
      return refusalJson({
        status: 400,
        code: "bad_body",
        error: COORD_REFUSALS.badBody,
      });
    const show = fileShowOf(row.fileType);
    if (show === "other")
      return refusalJson({
        status: 415,
        code: "not_shown",
        error: "This file can only be downloaded.",
      });
    const bytes = await readCopy(
      id,
      row.keptId,
      show === "text" ? TEXT_MAX : undefined
    );
    if (!bytes)
      return refusalJson({
        status: 410,
        code: "file_gone",
        error: COORD_REFUSALS.fileGone,
      });
    return new Response(new Uint8Array(bytes), {
      headers: {
        ...SAFE,
        "Content-Type":
          show === "text" ? "text/plain; charset=utf-8" : row.fileType!,
        "Content-Length": String(bytes.length),
      },
    });
  } catch (error) {
    return coordFailed(error);
  }
}

// GET /api/coordinator/[id]/files/[itemId]?t=<ticket> - the file itself: a
// navigation from the owner's own page with a ticket it just got (single
// use, one minute). Always an attachment of one fixed type, never shown as
// a page
export async function GET(request: Request, { params }: Params) {
  const guard = coordGuard(request, "read");
  if ("refuse" in guard) return guard.refuse;
  if (guard.actor.kind !== "owner" || !isUserPageRequest(request))
    return coordJson({ error: "user_only" }, 403);
  const { id, itemId } = await params;
  const ticket = new URL(request.url).searchParams.get("t") ?? "";
  if (!takeFileTicket(ticket, id, itemId))
    return coordJson(
      {
        error: "This download link has expired. Start it again from Work.",
      },
      403
    );
  try {
    const hit = fileOf(id, itemId);
    if ("refuse" in hit) return hit.refuse;
    const { row } = hit;
    const bytes = await readCopy(id, row.keptId);
    if (!bytes)
      return refusalJson({
        status: 410,
        code: "file_gone",
        error: COORD_REFUSALS.fileGone,
      });
    const name = fileNameOf(row.ref ?? "");
    return new Response(new Uint8Array(bytes), {
      headers: {
        ...SAFE,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(bytes.length),
        "Content-Disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      },
    });
  } catch (error) {
    return coordFailed(error);
  }
}
