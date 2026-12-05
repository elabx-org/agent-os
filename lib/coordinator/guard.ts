/**
 * Labs' Coordinator chats: who may call each route. Server only.
 *
 * - Flag off, or this AgentOS is a linked machine: 404, as for any path.
 * - A linked machine's call, or anything that came over the link: 403.
 * - "owner" (pause, resume, stop, slots, delete): the owner's page with
 *   its proof (requireUser); a chat is refused.
 * - "write" (make or change a plan and its tasks): the owner's page, or a
 *   chat through the MCP tools (x-agentos-origin: agent), named from
 *   x-agentos-actor; the routes then let a chat change its own plan only.
 * - "read": the owner's page (a same-origin GET carries no Origin, so its
 *   proof cookie), or a chat (its own plans only, the routes decide).
 * A caller that is neither is refused with user_only, so a page with a
 * stale proof gets a fresh one and asks again.
 */

import { NextResponse } from "next/server";
import { agentActorSessionId } from "@/lib/agent-actions";
import { isAgentOrigin } from "@/lib/agent-origin";
import { getDb } from "@/lib/db";
import { getFlag } from "@/lib/flags";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import {
  LINK_MACHINE_HEADER,
  LINK_PROOF_HEADER,
  LINK_RELAY_HEADER,
} from "@/lib/link/protocol";
import { isUserPageRequest, requireUser } from "@/lib/user-proof";
import {
  BODY_MAX,
  COORD_REFUSALS,
  type CoordActor,
  type CoordRefusal,
} from "./types";

export const NO_STORE = { "Cache-Control": "no-store" };

export function coordJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export function refusalJson(refusal: CoordRefusal): NextResponse {
  return coordJson(
    { error: refusal.error, code: refusal.code },
    refusal.status
  );
}

const LINK_HEADERS = [
  LINK_PROOF_HEADER,
  LINK_MACHINE_HEADER,
  LINK_RELAY_HEADER,
];
const overLink = (request: Request) =>
  LINK_HEADERS.some((h) => request.headers.has(h)) ||
  [...request.headers.keys()].some((k) =>
    k.toLowerCase().startsWith("x-agentos-link-")
  );

/** Who is asking, or the refusal to send back */
export function coordGuard(
  request: Request,
  need: "read" | "write" | "owner"
): { actor: CoordActor } | { refuse: NextResponse } {
  if (!getFlag("coordinator") || isMachineMode())
    return { refuse: coordJson({ error: "not_found" }, 404) };
  if (overLink(request) || fromMachine(request))
    return {
      refuse: coordJson({ error: "user_only", code: "machine" }, 403),
    };
  if (isAgentOrigin(request)) {
    if (need === "owner")
      return {
        refuse: refusalJson({
          status: 403,
          code: "owner_only",
          error: COORD_REFUSALS.ownerOnly,
        }),
      };
    return {
      actor: {
        kind: "agent",
        sessionId: agentActorSessionId(request, getDb()),
      },
    };
  }
  if (need === "read") {
    if (isUserPageRequest(request)) return { actor: { kind: "owner" } };
    return {
      refuse: coordJson({ error: "user_only", reason: "no_proof" }, 403),
    };
  }
  const proof = requireUser(request);
  if (!proof.ok)
    return {
      refuse: coordJson({ error: "user_only", reason: proof.reason }, 403),
    };
  return { actor: { kind: "owner" } };
}

/** A write's JSON body, or the refusal: JSON only, at most BODY_MAX */
export async function coordBody(
  request: Request
): Promise<{ body: unknown } | { refuse: NextResponse }> {
  const type = (request.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "application/json")
    return { refuse: coordJson({ error: "Send JSON" }, 415) };
  const length = request.headers.get("content-length");
  if (length !== null && !(Number(length) <= BODY_MAX))
    return { refuse: coordJson({ error: "Too large", code: "too_long" }, 413) };
  const text = await request.text();
  if (text.length > BODY_MAX)
    return { refuse: coordJson({ error: "Too large", code: "too_long" }, 413) };
  try {
    return { body: text ? JSON.parse(text) : {} };
  } catch {
    return { refuse: coordJson({ error: "Send JSON" }, 400) };
  }
}

/** The answer when a route throws: nothing about why goes to the caller */
export function coordFailed(error: unknown): NextResponse {
  console.error("[coordinator]", error);
  return coordJson({ error: "Something went wrong with the plan" }, 500);
}

export const isPlanId = (id: string) => /^plan_[0-9a-f]{12}$/.test(id);
export const isTaskId = (id: string) => /^task_[0-9a-f]{12}$/.test(id);
