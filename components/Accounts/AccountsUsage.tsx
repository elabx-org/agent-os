"use client";

import {
  DropdownMenuItem,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import {
  AccountMeters,
  AccountTile,
  DefaultBadge,
  accountTone,
} from "./AccountBits";
import { useAccountUsage } from "@/data/ai-accounts";
import type { AiAccount } from "@/lib/ai-accounts/types";
import { openSettings } from "@/stores/settingsPage";

function AccountUsageCard({
  account,
  accounts,
}: {
  account: AiAccount;
  accounts: readonly AiAccount[];
}) {
  const signedOut = account.signedIn === "no";
  const { data: usage } = useAccountUsage(account.id, !signedOut);
  return (
    <div
      data-account={account.id}
      className="bg-foreground/[0.05] flex flex-col gap-2.5 rounded-2xl px-3 py-2.5"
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
        <span className="flex-1" />
        <span className="text-muted-foreground shrink-0 text-[12px]">
          {account.chats === 1 ? "1 chat" : `${account.chats} chats`}
        </span>
      </div>
      {signedOut ? (
        <span className="text-muted-foreground text-[13px]">Signed out</span>
      ) : (
        <AccountMeters usage={usage} />
      )}
    </div>
  );
}

/**
 * The usage pill tapped (Labs' accounts, two or more): every account's
 * 5-hour and weekly use, when each resets and how many chats are on it,
 * then Manage accounts. Inside the pill's menu: a popover with a mouse, a
 * sheet on touch
 */
export function AccountsUsage({
  accounts,
}: {
  accounts: readonly AiAccount[];
}) {
  return (
    <>
      <DropdownMenuLabel>Usage</DropdownMenuLabel>
      <div className="flex flex-col gap-2 px-1 pb-1">
        {accounts.map((a) => (
          <AccountUsageCard key={a.id} account={a} accounts={accounts} />
        ))}
      </div>
      <DropdownMenuItem onSelect={() => openSettings("accounts")}>
        Manage accounts
      </DropdownMenuItem>
    </>
  );
}
