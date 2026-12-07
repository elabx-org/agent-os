"use client";

import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import {
  AccountTile,
  accountTone,
  usageWords,
} from "@/components/Accounts/AccountBits";
import { defaultForNewChats, useAccountUsage } from "@/data/ai-accounts";
import type { AiAccount } from "@/lib/ai-accounts/types";

/** The account New starts the chat on: the pick, else the default */
export function pickedAccount(
  accounts: readonly AiAccount[],
  picked: string | null
): AiAccount | undefined {
  return (
    (picked && accounts.find((a) => a.id === picked)) ||
    defaultForNewChats(accounts)
  );
}

/** "[W] Work": the chip's or row's value */
export function AccountValue({
  accounts,
  picked,
}: {
  accounts: readonly AiAccount[];
  picked: string | null;
}) {
  const account = pickedAccount(accounts, picked);
  if (!account) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <AccountTile
        label={account.label}
        tone={accountTone(account.id, accounts)}
        size="xs"
      />
      <span className="min-w-0 truncate">{account.label}</span>
    </span>
  );
}

function AccountItem({
  account,
  accounts,
}: {
  account: AiAccount;
  accounts: readonly AiAccount[];
}) {
  const { data: usage } = useAccountUsage(
    account.id,
    account.signedIn !== "no"
  );
  const words = [
    account.forNewChats && "Default",
    account.signedIn === "no" ? "Signed out" : usageWords(usage, "picker"),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <DropdownMenuRadioItem value={account.id} className="py-2">
      <span className="flex min-w-0 items-center gap-2.5">
        <AccountTile
          label={account.label}
          tone={accountTone(account.id, accounts)}
        />
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{account.label}</span>
          {words && (
            <span className="text-muted-foreground truncate text-xs">
              {words}
            </span>
          )}
        </span>
      </span>
    </DropdownMenuRadioItem>
  );
}

/**
 * New → AI account (Labs' accounts): each account with how much of its
 * 5-hour allowance is used; the default for new chats first marked
 */
export function AccountItems({
  accounts,
  picked,
  onPick,
}: {
  accounts: readonly AiAccount[];
  picked: string | null;
  onPick: (id: string) => void;
}) {
  const current = pickedAccount(accounts, picked);
  return (
    <>
      <DropdownMenuLabel>AI account</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={current?.id ?? ""} onValueChange={onPick}>
        {accounts.map((a) => (
          <AccountItem key={a.id} account={a} accounts={accounts} />
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
}
