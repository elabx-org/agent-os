/**
 * Labs' To-dos: who may call each route. Server only.
 *
 * - Flag off, or this AgentOS is a linked machine: 404, as for any path.
 * - A linked machine's call, or anything that came over the link: 403.
 * - "owner" (start, done, reopen, delete): the owner's page with its proof
 *   (requireUser); a chat is refused.
 * - "write" (create, update): the owner's page, or a chat through the MCP
 *   tools (x-agentos-origin: agent), named from x-agentos-actor.
 * - "read": the owner's page (a same-origin GET carries no Origin, so its
 *   proof cookie), or a chat.
 * A caller that is neither is refused with user_only, so a page with a
 * stale proof gets a fresh one and asks again.
 */

import { NextResponse } from "next/server";
import { agentActorSessionId } from "@/lib/agent-actions";
import { isAgentOrigin } from "@/lib/agent-origin";
import { getDb, queries, type Session } from "@/lib/db";
import { getFlag } from "@/lib/flags";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import {
  LINK_MACHINE_HEADER,
  LINK_PROOF_HEADER,
  LINK_RELAY_HEADER,
} from "@/lib/link/protocol";
import { isUserPageRequest, requireUser } from "@/lib/user-proof";
import { cleanName, ownerOnlyRefusal } from "./rules";
import { BODY_MAX, type TodoActor, type TodoRefusal } from "./types";

export const NO_STORE = { "Cache-Control": "no-store" };

export function todosJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export function refusalJson(refusal: TodoRefusal): NextResponse {
  return todosJson(
    { error: refusal.error, code: refusal.code },
    refusal.status
  );
}

// Any of these means the call came over the link, never straight from the
// owner's page or a chat on this server (as lib/pulls/guard.ts)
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

const notFound = () => todosJson({ error: "not_found" }, 404);

/** The chat an agent's request comes from, named as it is now */
function agentActor(request: Request): TodoActor {
  const db = getDb();
  const sessionId = agentActorSessionId(request, db);
  const session = sessionId
    ? (queries.getSession(db).get(sessionId) as Session | undefined)
    : undefined;
  return {
    kind: "agent",
    sessionId: session ? session.id : null,
    name: cleanName(session?.name ?? "") || "a chat",
  };
}

/** Who is asking, or the refusal to send back */
export function todosGuard(
  request: Request,
  need: "read" | "write" | "owner"
): { actor: TodoActor } | { refuse: NextResponse } {
  if (!getFlag("todos") || isMachineMode()) return { refuse: notFound() };
  // A linked machine, or anything over the link: never, read or write
  if (overLink(request) || fromMachine(request))
    return {
      refuse: todosJson({ error: "user_only", code: "machine" }, 403),
    };
  if (isAgentOrigin(request)) {
    if (need === "owner") return { refuse: refusalJson(ownerOnlyRefusal()) };
    return { actor: agentActor(request) };
  }
  if (need === "read") {
    if (isUserPageRequest(request)) return { actor: { kind: "owner" } };
    return {
      refuse: todosJson({ error: "user_only", reason: "no_proof" }, 403),
    };
  }
  const proof = requireUser(request);
  if (!proof.ok)
    return {
      refuse: todosJson({ error: "user_only", reason: proof.reason }, 403),
    };
  return { actor: { kind: "owner" } };
}

/** A write's JSON body, or the refusal: JSON only, at most BODY_MAX */
export async function todoBody(
  request: Request
): Promise<{ body: unknown } | { refuse: NextResponse }> {
  const type = (request.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "application/json")
    return { refuse: todosJson({ error: "Send JSON" }, 415) };
  const length = request.headers.get("content-length");
  if (length !== null && !(Number(length) <= BODY_MAX))
    return { refuse: todosJson({ error: "Too large", code: "too_long" }, 413) };
  const text = await request.text();
  if (text.length > BODY_MAX)
    return { refuse: todosJson({ error: "Too large", code: "too_long" }, 413) };
  try {
    return { body: text ? JSON.parse(text) : {} };
  } catch {
    return { refuse: todosJson({ error: "Send JSON" }, 400) };
  }
}

/** The answer when a route throws: nothing about why goes to the caller */
export function todosFailed(error: unknown): NextResponse {
  console.error("[todos]", error);
  return todosJson({ error: "Something went wrong with the to-dos" }, 500);
}

/** A to-do id as the routes take it */
export const isTodoId = (id: string) => /^todo_[0-9a-f]{12}$/.test(id);
