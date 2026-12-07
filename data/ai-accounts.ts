"use client";

import { useQuery, type QueryClient } from "@tanstack/react-query";
import { fetchAsUser, refusalText } from "@/lib/client/user-fetch";
import { useFlag } from "@/hooks/useFlags";
import type { Session } from "@/lib/db";
import type {
  AiAccount,
  OtherAccount,
  RanAs,
  SessionAccount,
} from "@/lib/ai-accounts/types";
import type { UsageData } from "@/components/UsageMonitor";
import { sessionKeys } from "./sessions/keys";

/**
 * Labs' "Several AI accounts" on the page: the accounts, each one's usage,
 * and the owner's changes (lib/ai-accounts, app/api/ai-accounts). Nothing
 * is asked for while the flag is off.
 */

export const accountKeys = {
  all: ["ai-accounts"] as const,
  /** Beside the usage pill's own ["claude-usage"], never in place of it */
  usage: (id: string) => ["claude-usage", "account", id] as const,
};

/** A session as the API answers it with the flag on */
export type SessionWithAccount = Session & {
  aiAccount?: SessionAccount;
  otherAccounts?: OtherAccount[];
  /** The hub named an account by its label when it started this chat */
  ranAs?: RanAs;
};

/** Which account the hub's label led to, for a chat the hub started here */
export function ranAsOf(session: Session | null | undefined): RanAs | null {
  return (session as SessionWithAccount | null | undefined)?.ranAs ?? null;
}

/** The account a session runs on, when the API said (flag on, Claude) */
export function sessionAccountOf(
  session: Session | null | undefined
): SessionAccount | null {
  return (session as SessionWithAccount | null | undefined)?.aiAccount ?? null;
}

/** The other accounts a limited session could carry on under */
export function otherAccountsOf(
  session: Session | null | undefined
): OtherAccount[] {
  return (
    (session as SessionWithAccount | null | undefined)?.otherAccounts ?? []
  );
}

async function readError(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as {
    error?: string;
    reason?: string;
  } | null;
  return body ? refusalText(body) : fallback;
}

/** GET /api/ai-accounts: every account, the default first. Flag on only */
export function useAiAccounts() {
  const on = useFlag("accounts");
  return useQuery<AiAccount[]>({
    queryKey: accountKeys.all,
    queryFn: async () => {
      const res = await fetch("/api/ai-accounts");
      if (!res.ok) throw new Error(await readError(res, "Couldn't load"));
      return ((await res.json()) as { accounts: AiAccount[] }).accounts;
    },
    enabled: on,
    staleTime: 15_000,
    refetchInterval: on ? 60_000 : false,
    retry: 1,
  });
}

/**
 * The accounts when the page should show them at all: the flag on and two
 * or more (one account changes nothing in a chat). Null otherwise
 */
export function useAccountChoice(): AiAccount[] | null {
  const on = useFlag("accounts");
  const { data } = useAiAccounts();
  return on && data && data.length >= 2 ? data : null;
}

/** The account new chats start on (the page's "Default") */
export function defaultForNewChats(
  accounts: readonly AiAccount[]
): AiAccount | undefined {
  return accounts.find((a) => a.forNewChats) ?? accounts[0];
}

async function fetchUsage(id: string): Promise<UsageData | null> {
  const url =
    id === "default"
      ? "/api/claude-usage"
      : `/api/claude-usage?account=${encodeURIComponent(id)}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  return (await res.json()) as UsageData;
}

/**
 * One account's figures (GET /api/claude-usage?account=<id>); null when it
 * has none (signed out, not reported). Off unless `enabled`
 */
export function useAccountUsage(id: string | null | undefined, enabled = true) {
  return useQuery<UsageData | null>({
    queryKey: accountKeys.usage(id ?? "default"),
    queryFn: () => fetchUsage(id ?? "default"),
    enabled: enabled && !!id,
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: 1,
  });
}

/** Figures fit to show: the usage answered with numbers */
export function usageFigures(data: UsageData | null | undefined) {
  if (!data || data.error) return null;
  const pct = (n: number | null | undefined) =>
    Math.max(0, Math.min(100, Math.round(n ?? 0)));
  return {
    plan: data.plan || null,
    session: pct(data.five_hour?.utilization),
    sessionResets: data.five_hour?.resets_at ?? null,
    week: pct(data.seven_day?.utilization),
    weekResets: data.seven_day?.resets_at ?? null,
  };
}

async function send(
  url: string,
  method: string,
  body: unknown,
  fallback: string
): Promise<Response> {
  const res = await fetchAsUser(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok)
    throw new AccountRequestError(
      await readError(res, fallback),
      res.status,
      res
    );
  return res;
}

/** A refused change, with what the route answered */
export class AccountRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly response: Response
  ) {
    super(message);
  }
}

/** POST /api/ai-accounts {label} (asks the phone when ask-first is on) */
export async function addAccount(label: string): Promise<AiAccount> {
  const res = await send(
    "/api/ai-accounts",
    "POST",
    { label },
    "Couldn't add the account"
  );
  return ((await res.json()) as { account: AiAccount }).account;
}

/** PATCH /api/ai-accounts/<id> {label} */
export async function renameAccount(
  id: string,
  label: string
): Promise<AiAccount> {
  const res = await send(
    `/api/ai-accounts/${encodeURIComponent(id)}`,
    "PATCH",
    { label },
    "Couldn't rename it"
  );
  return ((await res.json()) as { account: AiAccount }).account;
}

/** PATCH /api/ai-accounts/<id> {forNewChats: true} */
export async function makeDefaultAccount(id: string): Promise<AiAccount> {
  const res = await send(
    `/api/ai-accounts/${encodeURIComponent(id)}`,
    "PATCH",
    { forNewChats: true },
    "Couldn't make it the default"
  );
  return ((await res.json()) as { account: AiAccount }).account;
}

/** The chats a 409 named: the account can't go while they're on it */
export interface ChatOnAccount {
  id: string;
  name: string;
}

/**
 * DELETE /api/ai-accounts/<id> (asks the phone when ask-first is on).
 * In use: { chats } instead of throwing
 */
export async function removeAccount(
  id: string
): Promise<{ ok: true } | { chats: ChatOnAccount[]; error: string }> {
  const res = await fetchAsUser(`/api/ai-accounts/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (res.status === 409) {
    const body = (await res.json().catch(() => null)) as {
      error?: string;
      chats?: ChatOnAccount[];
    } | null;
    return {
      chats: body?.chats ?? [],
      error: body?.error ?? "Chats are on this account",
    };
  }
  if (!res.ok)
    throw new AccountRequestError(
      await readError(res, "Couldn't remove it"),
      res.status,
      res
    );
  return { ok: true };
}

/** POST /api/ai-accounts/<id>/sign-in-session: the terminal to sign in in */
export async function startSignIn(id: string): Promise<Session> {
  const res = await send(
    `/api/ai-accounts/${encodeURIComponent(id)}/sign-in-session`,
    "POST",
    undefined,
    "Couldn't open the sign-in terminal"
  );
  return ((await res.json()) as { session: Session }).session;
}

export type SwitchOutcome =
  | { ok: true; session: Session }
  | { busy: true; error: string };

/**
 * POST /api/sessions/<id>/account {account, force?}: the chat carries on
 * under another account (a restart, resuming the same conversation).
 * Claude mid-turn: { busy } unless `force`
 */
export async function switchChatAccount(
  sessionId: string,
  account: string,
  force = false
): Promise<SwitchOutcome> {
  const res = await fetchAsUser(
    `/api/sessions/${encodeURIComponent(sessionId)}/account`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(force ? { account, force: true } : { account }),
    }
  );
  const body = (await res.json().catch(() => null)) as {
    error?: string;
    reason?: string;
    busy?: boolean;
    session?: Session;
  } | null;
  if (res.status === 409 && body?.busy)
    return { busy: true, error: body.error ?? "Claude is busy" };
  if (!res.ok || !body?.session)
    throw new AccountRequestError(
      body ? refusalText(body) : "Couldn't switch the account",
      res.status,
      res
    );
  return { ok: true, session: body.session };
}

/** After a change: the accounts, the sessions (their labels), the usage */
export function refreshAccounts(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: accountKeys.all });
  void queryClient.invalidateQueries({ queryKey: sessionKeys.list() });
}
