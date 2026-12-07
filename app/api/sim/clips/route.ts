import { NextResponse } from "next/server";
import { CLIP_ID, CLIP_TEXT, clipFileName } from "@/lib/sim/clips";
import { clipStore, clipsGuard } from "@/lib/sim/clips-http";
import { json, noStore, readBody, refused } from "@/lib/sim/http";

export const dynamic = "force-dynamic";

// POST /api/sim/clips {op:"list"} | {op:"get", id} | {op:"delete", id} -
// the simulator clips the owner recorded on their page: the list (newest
// first), one clip's video, or deleting one. The owner's page only; 404
// while Labs' iOS Simulator is off
export async function POST(request: Request): Promise<NextResponse> {
  const no = clipsGuard(request);
  if (no) return no;
  const read = await readBody(request);
  if ("no" in read) return read.no;
  const { op, id } = read.body;
  const store = clipStore();
  if (op === "list") {
    if (id !== undefined) return refused("bad_request", 400);
    return json({
      clips: store.list().map((r) => ({ ...r, name: clipFileName(r) })),
    });
  }
  if ((op !== "get" && op !== "delete") || typeof id !== "string")
    return refused("bad_request", 400);
  if (!CLIP_ID.test(id)) return refused("bad_request", 400);
  if (op === "delete") {
    return store.remove(id)
      ? json({ ok: true })
      : refused("not_found", 404, CLIP_TEXT.gone);
  }
  const got = store.get(id);
  if (!got) return refused("not_found", 404, CLIP_TEXT.gone);
  return new NextResponse(new Uint8Array(got.data), {
    status: 200,
    headers: {
      ...noStore,
      "Content-Type": got.rec.type,
      "Content-Length": String(got.data.length),
      "Content-Disposition": `attachment; filename="${clipFileName(got.rec)}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
