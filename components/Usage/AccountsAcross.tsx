"use client";

import { Laptop, Server } from "lucide-react";
import {
  AccountMeters,
  AccountTile,
  DefaultBadge,
  accountTone,
} from "@/components/Accounts/AccountBits";
import type { UsageData } from "@/components/UsageMonitor";
import type {
  AccountRowView,
  MachineAccountsView,
} from "@/lib/usage/accounts-view";
import type { AccountLimits, UsageRange } from "@/lib/usage/types";
import { RANGE_LABEL, formatCost, formatTokens } from "@/lib/usage/view";
import { cn } from "@/lib/utils";

const NO_EXTRA = {
  is_enabled: false,
  utilization: null,
  used_credits: null,
  monthly_limit: null,
};

/** An account's figures in the shape the account meters draw */
function asUsage(a: AccountLimits): UsageData | null {
  if (!a.fiveHour && !a.week) return null;
  return {
    five_hour: {
      utilization: a.fiveHour?.pct ?? null,
      resets_at: a.fiveHour?.resetsAt ?? null,
    },
    seven_day: {
      utilization: a.week?.pct ?? null,
      resets_at: a.week?.resetsAt ?? null,
    },
    seven_day_sonnet: null,
    seven_day_opus: null,
    extra_usage: NO_EXTRA,
    plan: a.plan ?? "",
  };
}

function missingText(a: AccountLimits): string {
  switch (a.missing) {
    case "signed_out":
      return "Signed out";
    case "waiting":
      return "Limits come back once Claude Code renews its sign-in.";
    default:
      return a.signedIn === "unknown"
        ? "No limits reported. On a Mac the sign-in is in the Keychain, which AgentOS doesn't read."
        : "No limits reported yet.";
  }
}

function activityText(
  a: AccountRowView["activity"],
  range: UsageRange
): string {
  const span = RANGE_LABEL[range].toLowerCase();
  if (!a || (!a.tokens && !a.chats))
    return range === "today" ? "No chats today" : `No chats in ${span}`;
  const cost = a.cost > 0 || a.unpriced === 0 ? formatCost(a.cost) : null;
  const chats = a.chats === 1 ? "1 chat" : `${a.chats} chats`;
  return [`${formatTokens(a.tokens)} tokens`, cost, chats]
    .filter(Boolean)
    .join(" · ");
}

function AccountRow({
  account,
  accounts,
  range,
}: {
  account: AccountRowView;
  accounts: readonly AccountRowView[];
  range: UsageRange;
}) {
  const usage = asUsage(account);
  return (
    <li
      data-usage-account={account.id}
      className="bg-foreground/[0.05] flex min-w-0 flex-col gap-2.5 rounded-2xl px-3 py-2.5"
    >
      <div className="flex min-w-0 items-center gap-2">
        <AccountTile
          label={account.label}
          tone={accountTone(account.id, accounts)}
          size="xs"
        />
        <span className="min-w-0 truncate text-[14px] font-semibold">
          {account.label}
        </span>
        {account.forNewChats && <DefaultBadge />}
        {account.plan && (
          <span className="text-muted-foreground shrink-0 text-[13px]">
            {account.plan}
          </span>
        )}
      </div>
      {usage ? (
        <AccountMeters usage={usage} row />
      ) : (
        <span className="text-muted-foreground text-[13px]">
          {missingText(account)}
        </span>
      )}
      {account.stale && usage && (
        <span className="text-muted-foreground text-[12px]">
          The last figures AgentOS had.
        </span>
      )}
      <span className="text-muted-foreground text-[13px] tabular-nums">
        {activityText(account.activity, range)}
      </span>
    </li>
  );
}

function MachineBlock({
  view,
  range,
}: {
  view: MachineAccountsView;
  range: UsageRange;
}) {
  const Icon = view.here ? Server : Laptop;
  return (
    <div
      data-usage-machine={view.id}
      data-usage-machine-status={view.status}
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
        <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" />
        <b className="min-w-0 truncate font-semibold">{view.name}</b>
        {view.status === "loading" && (
          <span className="text-muted-foreground">Reading…</span>
        )}
      </div>
      {view.line && (
        <p
          className={cn(
            "text-[13px]",
            view.status === "error" ? "text-nx-warn" : "text-muted-foreground"
          )}
        >
          {view.line}
        </p>
      )}
      {view.accounts.length > 0 && (
        <ul className="grid gap-2 @3xl:grid-cols-2">
          {view.accounts.map((a) => (
            <AccountRow
              key={a.id}
              account={a}
              accounts={view.accounts}
              range={range}
            />
          ))}
        </ul>
      )}
      {view.other && (view.other.tokens > 0 || view.other.chats > 0) && (
        <p className="text-muted-foreground text-[12px]">
          Not started by AgentOS: {activityText(view.other, range)}
        </p>
      )}
    </div>
  );
}

/**
 * Labs' Usage with Labs' AI accounts: every account on every machine, its
 * 5-hour and weekly limits with when they reset, and the range's activity
 * on it. One column on a phone and the closed Duo; two accounts a row on
 * a wide page
 */
export function AccountsAcrossCard({
  machines,
  range,
}: {
  machines: readonly MachineAccountsView[];
  range: UsageRange;
}) {
  return (
    <section
      aria-label="AI accounts"
      data-usage-accounts
      className="group-card nx-desk:rounded-[10px] flex min-w-0 flex-col gap-4 p-3.5"
    >
      <div className="flex flex-col gap-0.5">
        <b className="font-semibold">AI accounts</b>
        <span className="text-muted-foreground text-[13px]">
          Every machine&apos;s accounts, read from each when you open this page.
        </span>
      </div>
      {machines.map((m) => (
        <MachineBlock key={m.id} view={m} range={range} />
      ))}
    </section>
  );
}
