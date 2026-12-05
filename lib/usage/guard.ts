/**
 * Labs' Usage: who may call /api/usage. Server only.
 *
 * - Flag off: 404, as for any path.
 * - A session on another machine, through the link: 403.
 * - "read" (GET /api/usage): the owner's page (its proof cookie, a
 *   same-origin GET), or a chat on this server (x-agentos-origin: agent).
 *   On a linked machine the hub's owner page reaches it the same way, down
 *   the link with the machine's own proof, so the hub can show its totals.
 * - "owner" (POST /api/usage/rescan): the owner's page with its proof
 *   (requireUser); a chat is refused.
 */

import { NextResponse } from "next/server";
import { isAgentOrigin } from "@/lib/agent-origin";
import { getFlag } from "@/lib/flags";
import { fromMachine } from "@/lib/link/from-machine";
import { isUserPageRequest, requireUser } from "@/lib/user-proof";

export const NO_STORE = { "Cache-Control": "no-store" };

export function usageJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/** The refusal to send back, or null when the caller may go on */
export function usageGuard(
  request: Request,
  need: "read" | "owner"
): NextResponse | null {
  if (!getFlag("usage")) return usageJson({ error: "not_found" }, 404);
  if (fromMachine(request))
    return usageJson({ error: "user_only", code: "machine" }, 403);
  if (isAgentOrigin(request)) {
    if (need === "read") return null;
    return usageJson(
      {
        error: "Only you can do this, on your AgentOS page",
        code: "owner_only",
      },
      403
    );
  }
  if (need === "read") {
    if (isUserPageRequest(request)) return null;
    return usageJson({ error: "user_only", reason: "no_proof" }, 403);
  }
  const proof = requireUser(request);
  if (!proof.ok)
    return usageJson({ error: "user_only", reason: proof.reason }, 403);
  return null;
}

/** The answer when a route throws: nothing about why goes to the caller */
export function usageFailed(error: unknown): NextResponse {
  console.error("[usage]", error);
  return usageJson({ error: "Something went wrong reading usage" }, 500);
}
