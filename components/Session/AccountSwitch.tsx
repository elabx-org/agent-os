"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Repeat } from "lucide-react";
import type { Session } from "@/lib/db";
import { isPaused } from "@/lib/handoff-types";
import { isSettled } from "@/lib/settle-types";
import { haptic } from "@/lib/haptics";
import { cn } from "@/lib/utils";
import {
  AccountTile,
  accountTone,
  usageWords,
} from "@/components/Accounts/AccountBits";
import {
  ranAsOf,
  refreshAccounts,
  sessionAccountOf,
  switchChatAccount,
  useAccountChoice,
  useAccountUsage,
} from "@/data/ai-accounts";
import { ranAsText, type AiAccount } from "@/lib/ai-accounts/types";

/**
 * Tells the page the chat started again (app/page.tsx attaches it), as the
 * restart route's callers do
 */
export function announceRestarted(session: Session): void {
  window.dispatchEvent(
    new CustomEvent("agentos-session-restarted", { detail: { session } })
  );
}

function AccountLine({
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
  const words =
    account.signedIn === "no" ? "Signed out" : usageWords(usage, "picker");
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5">
      <AccountTile
        label={account.label}
        tone={accountTone(account.id, accounts)}
      />
      <span className="flex min-w-0 flex-col text-left">
        <span className="truncate text-[15px]">{account.label}</span>
        {words && (
          <span className="text-muted-foreground truncate text-[12px]">
            {words}
          </span>
        )}
      </span>
    </span>
  );
}

type Ask =
  | { kind: "pick" }
  | { kind: "confirm"; to: AiAccount }
  | { kind: "busy"; to: AiAccount; error: string };

/**
 * The model chip's sheet, "AI account" (Labs' accounts, two or more): which
 * account the chat runs on, and Switch account. Switching restarts the chat
 * resuming the same conversation under the other account, so it asks here
 * first; Claude mid-turn, it says so and offers Switch anyway
 */
export function AccountSwitch({
  session,
  onDone,
}: {
  session: Session;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const accounts = useAccountChoice();
  const current = sessionAccountOf(session);
  const ranAs = ranAsOf(session);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [sending, setSending] = useState(false);
  if (!accounts || !current) return null;
  if ((session.agent_type || "claude") !== "claude") return null;
  const frozen = isPaused(session) || isSettled(session);
  const mine = accounts.find((a) => a.id === current.id);
  const others = accounts.filter((a) => a.id !== current.id);

  const go = async (to: AiAccount, force: boolean) => {
    setSending(true);
    try {
      const result = await switchChatAccount(session.id, to.id, force);
      if ("busy" in result) {
        setAsk({ kind: "busy", to, error: result.error });
        return;
      }
      haptic("success");
      refreshAccounts(queryClient);
      announceRestarted(result.session);
      toast(`Now on ${to.label}`);
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't switch");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col gap-2" data-account-switch>
      <div className="text-muted-foreground flex items-center justify-between text-[13px]">
        <span className="text-foreground/90 font-semibold">AI account</span>
        <span>Switching restarts the chat</span>
      </div>
      <div className="flex min-h-12 items-center gap-2 rounded-2xl bg-[var(--sheet-fill)] px-3 py-2">
        {mine ? (
          <AccountLine account={mine} accounts={accounts} />
        ) : (
          <span className="min-w-0 flex-1 truncate text-[15px]">
            {current.label}
          </span>
        )}
        {!ask && others.length > 0 && (
          <button
            type="button"
            disabled={frozen || sending}
            onClick={() =>
              others.length === 1
                ? setAsk({ kind: "confirm", to: others[0] })
                : setAsk({ kind: "pick" })
            }
            className="pill pill-secondary pill-sm shrink-0 touch-manipulation gap-1.5 px-3 active:opacity-80 disabled:opacity-40"
          >
            <Repeat aria-hidden className="h-3.5 w-3.5" />
            Switch account
          </button>
        )}
      </div>
      {ranAs && ranAs.label === current.label && (
        <p
          data-chat-ran-as={ranAs.why}
          className="text-muted-foreground px-1 text-[13px]"
        >
          Started from another machine. {ranAsText(ranAs, "this machine")}.
        </p>
      )}

      {ask?.kind === "pick" && (
        <div
          role="radiogroup"
          aria-label="Switch to"
          className="flex flex-col gap-1.5"
        >
          {others.map((a) => (
            <button
              key={a.id}
              type="button"
              role="radio"
              aria-checked={false}
              onClick={() => setAsk({ kind: "confirm", to: a })}
              className="pick min-h-12 flex-row justify-start px-3 py-2"
            >
              <AccountLine account={a} accounts={accounts} />
            </button>
          ))}
          <button
            type="button"
            onClick={() => setAsk(null)}
            className="text-muted-foreground self-start px-1 py-1 text-[13px]"
          >
            Cancel
          </button>
        </div>
      )}

      {(ask?.kind === "confirm" || ask?.kind === "busy") && (
        <div
          role="alertdialog"
          aria-label={`Switch to ${ask.to.label}`}
          className="flex flex-col gap-2.5 rounded-2xl bg-[var(--sheet-fill)] px-3.5 py-3"
        >
          <p className="text-foreground/90 text-sm">
            {ask.kind === "busy"
              ? `${ask.error}. Switching now stops this turn; the chat picks up the same conversation under ${ask.to.label}.`
              : `Switch this chat to ${ask.to.label}? It restarts and picks up the same conversation, with everything it knows so far.`}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAsk(null)}
              disabled={sending}
              className="pill pill-secondary pill-sm touch-manipulation active:opacity-80"
            >
              Cancel
            </button>
            <span className="flex-1" />
            <button
              type="button"
              disabled={sending}
              onClick={() => void go(ask.to, ask.kind === "busy")}
              className={cn(
                "pill pill-primary pill-sm touch-manipulation gap-1.5 active:opacity-80 disabled:opacity-50"
              )}
            >
              {sending && (
                <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
              )}
              {ask.kind === "busy"
                ? "Switch anyway"
                : `Switch to ${ask.to.label}`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
