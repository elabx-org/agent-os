/**
 * Who may pick a chat's AI account (Labs' "Several AI accounts"): the
 * owner; a chat's own request inherits its parent chat's account and can
 * never pick or change one. Server only.
 */

import { NextResponse } from "next/server";
import { getDb } from "../db";
import { agentActorSessionId } from "../agent-actions";
import { requester, userOnly } from "../permission-guard";
import { isServerCall } from "../server-call";
import { viaLink } from "../sim/gate";
import {
  accountStore,
  accountsOn,
  newChatsAccount,
  projectAccountOf,
  resolveLinkLabel,
} from "./server";
import {
  ACCOUNT_LABEL_HEADER,
  CAP_ACCOUNTS,
  chooseAccount,
  labelFromLink,
  type AccountInputs,
} from "./match";
import { DEFAULT_ACCOUNT_ID, type RanAs } from "./types";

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
 * The account a new chat starts under (POST /api/sessions), in this order:
 * the owner's pick; AgentOS's own pick (a job's chat, lib/jobs/runner.ts,
 * with this boot's server-call proof); the account of this machine that
 * the label its hub sent names (a chat the hub's chat started here); the
 * account of the chat that asked (a chat's own request, which can never
 * pick one: an `aiAccount` it sends is ignored, as full access is capped);
 * the project's account; the account the owner chose for new chats. A
 * request that is neither the owner's nor marked as a chat's is refused
 * when it names one, as full access is. Not Claude, or the flag off: none.
 * `ranAs`: what to record when the hub named a label
 */
export function newSessionAccount(
  request: Request,
  body: { aiAccount?: unknown; projectId?: unknown } | null | undefined,
  agentType: string
): { id: string | null; ranAs?: RanAs } | { refuse: NextResponse } {
  if (!accountsOn() || agentType !== "claude") return { id: null };
  const who = requester(request);
  const asked = body?.aiAccount;
  const inputs: AccountInputs = { forNewChats: newChatsAccount() };
  if (who.by === "user" && asked !== undefined) {
    const picked = requestedAccount(asked);
    if (picked && "error" in picked)
      return {
        refuse: NextResponse.json({ error: picked.error }, { status: 400 }),
      };
    inputs.owner = { id: picked?.id ?? null };
  } else if (asked !== undefined && isServerCall(request)) {
    const picked = requestedAccount(asked);
    if (picked && !("error" in picked)) inputs.server = picked;
  } else if (who.by === null && asked !== undefined) {
    return { refuse: userOnly(who.reason) };
  }
  const project = projectAccountOf(body?.projectId);
  if (project) inputs.project = project;
  let ranAs: RanAs | undefined;
  if (!inputs.owner && !inputs.server) {
    const wanted = hubLabel(request);
    if (wanted) {
      // Without the label: the project's, else the default for new chats
      const fallback = chooseAccount({ ...inputs }).id;
      const found = resolveLinkLabel(wanted, fallback);
      inputs.label = { id: found.id };
      ranAs = found.ranAs;
    } else {
      const parent = parentSessionId(request);
      if (parent) inputs.parent = { id: accountOfSession(parent) };
    }
  }
  const { id } = chooseAccount(inputs);
  return ranAs ? { id, ranAs } : { id };
}

/** The hub this machine is linked to named CAP_ACCOUNTS in its welcome */
export function hubNamesAccounts(): boolean {
  const client = (
    globalThis as {
      __agentosLinkClient?: { hubCaps?: Set<string> } | null;
    }
  ).__agentosLinkClient;
  return client?.hubCaps?.has(CAP_ACCOUNTS) === true;
}

/**
 * The label the hub sent with a chat's start (ACCOUNT_LABEL_HEADER): only
 * on a call that came down this machine's link (the link client's per-boot
 * mark, which no caller here has) from a hub that named CAP_ACCOUNTS, so
 * it is the hub's own word and never a session's. Cleaned and bounded;
 * null otherwise
 */
export function hubLabel(
  request: Request,
  hubNamed: () => boolean = hubNamesAccounts
): string | null {
  const raw = request.headers.get(ACCOUNT_LABEL_HEADER);
  if (!raw || raw.length > 600) return null;
  if (!viaLink(request.headers) || !hubNamed()) return null;
  let text: string;
  try {
    text = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return labelFromLink(text);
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
