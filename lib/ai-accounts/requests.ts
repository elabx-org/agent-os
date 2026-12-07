/**
 * Who may pick a chat's AI account (Labs' "Several AI accounts"): the
 * owner; a chat's own request inherits its parent chat's account and can
 * never pick or change one. Server only.
 */

import { NextResponse } from "next/server";
import { getDb } from "../db";
import { agentActorSessionId } from "../agent-actions";
import { requester, userOnly } from "../permission-guard";
import { accountStore, accountsOn, newChatsAccount } from "./server";
import { DEFAULT_ACCOUNT_ID } from "./types";

/**
 * The account in a request body as its id, or undefined when the body
 * names none. "default" and null are the default (NULL in sessions)
 */
export function requestedAccount(
  value: unknown
): { id: string | null } | { error: string } | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === DEFAULT_ACCOUNT_ID) return { id: null };
  if (typeof value !== "string") return { error: "Unknown account" };
  const row = accountStore().get(value);
  if (!row) return { error: "Unknown account" };
  return { id: row.is_default ? null : row.id };
}

/**
 * The account a new chat starts under (POST /api/sessions): the owner's
 * pick; a chat's own request inherits the account of the chat that made it
 * and can never pick one (an `aiAccount` it sends is ignored, as full
 * access is capped); a request that is neither the owner's nor marked as a
 * chat's is refused when it names one, as full access is. Naming none, a
 * chat's request gets its parent's and anything else the account the
 * owner chose for new chats. Not Claude, or the flag off: none
 */
export function newSessionAccount(
  request: Request,
  body: { aiAccount?: unknown } | null | undefined,
  agentType: string
): { id: string | null } | { refuse: NextResponse } {
  if (!accountsOn() || agentType !== "claude") return { id: null };
  const who = requester(request);
  const asked = body?.aiAccount;
  if (who.by === "user" && asked !== undefined) {
    const picked = requestedAccount(asked);
    if (picked && "error" in picked)
      return {
        refuse: NextResponse.json({ error: picked.error }, { status: 400 }),
      };
    return { id: picked?.id ?? null };
  }
  if (who.by === null && asked !== undefined) {
    return { refuse: userOnly(who.reason) };
  }
  const parent = parentSessionId(request);
  if (parent) return { id: accountOfSession(parent) };
  return { id: newChatsAccount() };
}

/** The chat a request comes from (its agent marker), if any */
function parentSessionId(request: Request): string | null {
  try {
    return agentActorSessionId(request);
  } catch {
    return null;
  }
}

/** A chat's account column (null: the default), by id */
export function accountOfSession(sessionId: string): string | null {
  const row = getDb()
    .prepare(`SELECT ai_account FROM sessions WHERE id = ?`)
    .get(sessionId) as { ai_account: string | null } | undefined;
  return row?.ai_account ?? null;
}

/**
 * An account a request picks for a copy of a chat (fork, fresh start,
 * handoff): the owner's pick; a chat's own `aiAccount` is ignored (the
 * copy keeps its source's); one with neither proof nor marker is refused.
 * Undefined: none picked, the source's account carries over
 */
export function pickedAccount(
  request: Request,
  body: { aiAccount?: unknown } | null | undefined
): { picked?: { id: string | null } } | { refuse: NextResponse } {
  const asked = body?.aiAccount;
  if (!accountsOn() || asked === undefined) return {};
  const who = requester(request);
  if (who.by === "agent") return {};
  if (who.by === null) return { refuse: userOnly(who.reason) };
  const picked = requestedAccount(asked);
  if (picked && "error" in picked)
    return {
      refuse: NextResponse.json({ error: picked.error }, { status: 400 }),
    };
  return { picked: picked ?? undefined };
}
