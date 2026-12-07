/**
 * Labs' Usage with Labs' AI accounts: each account's 5-hour and weekly
 * figures and when they reset, for GET /api/usage/accounts. Labels and
 * numbers only: an account's folder and sign-in never leave this module.
 * Server only.
 */

import { getClaudeUsage, type UsageResult } from "@/lib/claude-usage";
import { listAccounts, usageAccountFor } from "@/lib/ai-accounts/server";
import type { AiAccount } from "@/lib/ai-accounts/types";
import type { AccountLimitBlock, AccountLimits } from "./types";

function block(
  value: { utilization: number | null; resets_at: string | null } | null
): AccountLimitBlock | null {
  if (!value || typeof value.utilization !== "number") return null;
  return {
    pct: Math.max(0, Math.min(100, Math.round(value.utilization))),
    resetsAt: typeof value.resets_at === "string" ? value.resets_at : null,
  };
}

/** One account's row from its usage answer (null: it wasn't asked) */
export function limitsOf(
  account: Pick<
    AiAccount,
    "id" | "label" | "isDefault" | "forNewChats" | "signedIn"
  >,
  result: UsageResult | null
): AccountLimits {
  const base = {
    id: account.id,
    label: account.label,
    isDefault: account.isDefault,
    forNewChats: account.forNewChats,
    signedIn: account.signedIn,
  };
  if (account.signedIn === "no" || !result)
    return {
      ...base,
      plan: null,
      fiveHour: null,
      week: null,
      stale: false,
      missing: account.signedIn === "no" ? "signed_out" : "none",
    };
  if (!("data" in result))
    return {
      ...base,
      plan: null,
      fiveHour: null,
      week: null,
      stale: false,
      missing: result.signIn === "waiting" ? "waiting" : "none",
    };
  const data = result.data;
  return {
    ...base,
    plan: data.plan || null,
    fiveHour: block(data.five_hour),
    week: block(data.seven_day),
    stale: data.stale === true,
    missing: null,
  };
}

/**
 * Every account of this server with its figures, read the way the usage
 * pill reads them (a cache, at most one real request a minute per
 * account). A signed-out account isn't asked
 */
export async function accountLimits(
  get: typeof getClaudeUsage = getClaudeUsage
): Promise<AccountLimits[]> {
  const out: AccountLimits[] = [];
  for (const account of listAccounts()) {
    if (account.signedIn === "no") {
      out.push(limitsOf(account, null));
      continue;
    }
    const usage = account.isDefault ? null : usageAccountFor(account.id);
    if (!account.isDefault && !usage) {
      out.push(limitsOf(account, null));
      continue;
    }
    const result = await get(usage).catch(() => null);
    out.push(limitsOf(account, result));
  }
  return out;
}
