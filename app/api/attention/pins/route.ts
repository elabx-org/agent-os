import {
  bad,
  json,
  offResponse,
  readJson,
  sessionKey,
  writeGuard,
} from "@/lib/attention/http";
import { addPin, removePin } from "@/lib/attention/store";
import { BODY_MAX, PINS_MAX, isMarkId } from "@/lib/attention/types";

// Pinned messages in a session's chat, by the transcript entry's id. The
// owner's alone; they are read with the note (GET /api/attention/note).

/** The longest excerpt taken in; the store clips it to one short line */
const EXCERPT_IN_MAX = 4000;

// POST /api/attention/pins - {machine, id, itemId, role, excerpt, ts}
export async function POST(request: Request) {
  const off = offResponse();
  if (off) return off;
  const refused = writeGuard(request);
  if (refused) return refused;
  const read = await readJson(request, BODY_MAX);
  if ("refused" in read) return read.refused;
  const { body } = read;
  const key = sessionKey(body.machine, body.id);
  if ("error" in key) return bad(key.error);
  if (!isMarkId(body.itemId)) return bad("Bad message id");
  if (body.role !== "user" && body.role !== "assistant") return bad("Bad role");
  if (typeof body.excerpt !== "string" || body.excerpt.length > EXCERPT_IN_MAX)
    return bad("Bad excerpt");
  const ts = body.ts ?? null;
  if (ts !== null && (typeof ts !== "string" || ts.length > 40))
    return bad("Bad time");
  try {
    const pin = addPin(key.machine, key.id, {
      itemId: body.itemId,
      role: body.role,
      excerpt: body.excerpt,
      ts,
    });
    if (pin === "limit")
      return json(
        { error: "pin_limit", message: `At most ${PINS_MAX} pinned messages` },
        409
      );
    return json({ pin });
  } catch (error) {
    console.error("[attention] pin:", error);
    return bad("Couldn't pin it", 500);
  }
}

// DELETE /api/attention/pins - {machine, id, itemId}
export async function DELETE(request: Request) {
  const off = offResponse();
  if (off) return off;
  const refused = writeGuard(request);
  if (refused) return refused;
  const read = await readJson(request, BODY_MAX);
  if ("refused" in read) return read.refused;
  const { body } = read;
  const key = sessionKey(body.machine, body.id);
  if ("error" in key) return bad(key.error);
  if (!isMarkId(body.itemId)) return bad("Bad message id");
  try {
    return json({ removed: removePin(key.machine, key.id, body.itemId) });
  } catch (error) {
    console.error("[attention] unpin:", error);
    return bad("Couldn't unpin it", 500);
  }
}
