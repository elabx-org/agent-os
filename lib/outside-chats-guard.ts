/**
 * Labs' "Bring in chats from the terminal": who may call
 * /api/sessions/outside. Server only.
 *
 * - Flag off: 404, as for any path.
 * - A session on another machine, through the link: 403.
 * - "read" (GET: the list, a preview): the owner's page, signed in when
 *   sign-in is set up (ownerReadRefusal). A chat is refused: the list
 *   names every folder on this server and the preview reads other chats.
 * - "owner" (POST: bring one in): the owner's proof (requireUser).
 *
 * On a linked machine's tab the hub's owner page reaches the machine's
 * own route down the link, with the machine's proof, like every owner
 * page call; the machine's own flag decides.
 */

import { NextResponse } from "next/server";
import { ownerReadRefusal } from "@/lib/attention/http";
import { getFlag } from "@/lib/flags";
import { fromMachine } from "@/lib/link/from-machine";
import { requireUser } from "@/lib/user-proof";

export const NO_STORE = { "Cache-Control": "no-store" };

export function outsideJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/** The refusal to send back, or null when the caller may go on */
export function outsideGuard(
  request: Request,
  need: "read" | "owner"
): NextResponse | null {
  if (!getFlag("bringIn")) return outsideJson({ error: "not_found" }, 404);
  if (fromMachine(request))
    return outsideJson({ error: "user_only", code: "machine" }, 403);
  if (need === "read") {
    const reason = ownerReadRefusal(request);
    return reason ? outsideJson({ error: "user_only", reason }, 403) : null;
  }
  const proof = requireUser(request);
  return proof.ok
    ? null
    : outsideJson({ error: "user_only", reason: proof.reason }, 403);
}
