/**
 * Who may call the chat browser's routes. Server only.
 *
 * - Labs' "Browser for chats" off, or this AgentOS is a linked machine:
 *   404 for every route, as if it weren't there. Nothing is started.
 * - A linked machine's call, or anything over the link: 403, always (this
 *   slice is the server's own browser, for the server's own chats).
 * - "chat" (POST /api/browser/chat): only a chat on this server through
 *   the agent-os MCP tools (x-agentos-origin: agent, named by its own
 *   x-agentos-actor), never a page (no Origin, no Sec-Fetch-Site).
 * - "read" (what the owner sees): the owner's page by its proof cookie.
 * - "owner" (the switch, the list, Stop, answers, Take over and input):
 *   the owner's page with its fresh proof (requireUser). A chat is refused
 *   even with the user's cookie, by its agent mark.
 */

import { NextResponse } from "next/server";
import { agentActorSessionId } from "../agent-actions";
import { isAgentOrigin } from "../agent-origin";
import { fromMachine } from "../link/from-machine";
import {
  LINK_MACHINE_HEADER,
  LINK_PROOF_HEADER,
  LINK_RELAY_HEADER,
} from "../link/protocol";
import { isUserPageRequest, requireUser } from "../user-proof";
import { browserLabOn } from "./settings";
import { CHAT_SESSION_RE } from "./types";

export const NO_STORE = { "Cache-Control": "no-store" };

export const browserJson = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

const LINK_HEADERS = [
  LINK_PROOF_HEADER,
  LINK_MACHINE_HEADER,
  LINK_RELAY_HEADER,
];

export function overLink(request: Request): boolean {
  return (
    LINK_HEADERS.some((h) => request.headers.has(h)) ||
    [...request.headers.keys()].some((k) =>
      k.toLowerCase().startsWith("x-agentos-link-")
    ) ||
    fromMachine(request) !== null
  );
}

/** The chat calling, by its session id, or the refusal */
export function chatGuard(
  request: Request
): { sessionId: string } | { refuse: NextResponse } {
  if (!browserLabOn())
    return { refuse: browserJson({ error: "not_found" }, 404) };
  if (overLink(request))
    return {
      refuse: browserJson(
        {
          error: "Sessions on other machines can't use this server's browser.",
          code: "from_machine",
        },
        403
      ),
    };
  if (
    !isAgentOrigin(request) ||
    request.headers.get("origin") !== null ||
    request.headers.get("sec-fetch-site") !== null
  )
    return {
      refuse: browserJson(
        {
          error:
            "Only a chat's browser tools use this. The owner uses the browser panel.",
          code: "chat_only",
        },
        403
      ),
    };
  const sessionId = agentActorSessionId(request);
  if (!sessionId || !CHAT_SESSION_RE.test(sessionId))
    return { refuse: browserJson({ error: "Which session?" }, 403) };
  return { sessionId };
}

/** The owner's page, or the refusal */
export function ownerGuard(
  request: Request,
  need: "read" | "owner"
): { refuse: NextResponse } | null {
  if (!browserLabOn())
    return { refuse: browserJson({ error: "not_found" }, 404) };
  if (overLink(request))
    return {
      refuse: browserJson({ error: "user_only", code: "machine" }, 403),
    };
  if (isAgentOrigin(request))
    return {
      refuse: browserJson(
        {
          error: "user_only",
          code: "owner_only",
          text: "Only the owner changes the browser's settings, from their own screen.",
        },
        403
      ),
    };
  if (need === "read") {
    if (isUserPageRequest(request)) return null;
    return {
      refuse: browserJson({ error: "user_only", reason: "no_proof" }, 403),
    };
  }
  const proof = requireUser(request);
  if (!proof.ok)
    return {
      refuse: browserJson({ error: "user_only", reason: proof.reason }, 403),
    };
  return null;
}

/** A JSON object body of at most max bytes */
export async function browserBody(
  request: Request,
  max = 4096
): Promise<{ body: Record<string, unknown> } | { refuse: NextResponse }> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max)
    return {
      refuse: browserJson({ error: "Too large", code: "too_long" }, 413),
    };
  let text = "";
  try {
    text = await request.text();
  } catch {
    return { refuse: browserJson({ error: "bad_request" }, 400) };
  }
  if (Buffer.byteLength(text) > max)
    return {
      refuse: browserJson({ error: "Too large", code: "too_long" }, 413),
    };
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return { body: v };
  } catch {}
  return {
    refuse: browserJson(
      { error: "Send a JSON object", code: "bad_request" },
      400
    ),
  };
}

export function browserFailed(error: unknown): NextResponse {
  console.error("[browser]", error);
  return browserJson(
    { error: "It didn't work. Try again.", code: "failed" },
    500
  );
}
