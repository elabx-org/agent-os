"use client";

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Hourglass, Loader2, Repeat } from "lucide-react";
import { toast } from "sonner";
import { GroupCard } from "@/components/a/GroupCard";
import { MachineTag } from "@/components/Machines/MachineTag";
import { Switch } from "@/components/ui/switch";
import { resumeErrorText } from "@/components/Chat/limited-model";
import { sessionKeys } from "@/data/sessions/keys";
import { queueKeys } from "@/hooks/useQueue";
import { useLimitClock } from "@/hooks/useSessionLimit";
import { LIMIT_TEXT_CLASS } from "@/lib/agent-state";
import { fetchAsUser } from "@/lib/client/user-fetch";
import {
  continueAllOn,
  groupLimits,
  groupTitle,
  resetLine,
  type LimitGroup,
} from "@/lib/limits/card";
import type { MachineTag as Tag } from "@/lib/machine-now";
import type { Session } from "@/lib/db";
import { cn } from "@/lib/utils";
import {
  otherAccountsOf,
  refreshAccounts,
  switchChatAccount,
  useAccountChoice,
  useAccountUsage,
} from "@/data/ai-accounts";
import { usageWords } from "@/components/Accounts/AccountBits";
import { announceRestarted } from "@/components/Session/AccountSwitch";
import type { AiAccount } from "@/lib/ai-accounts/types";

/** The card's "in 2 h 10 min" moves on by the minute */
const CLOCK_MS = 30_000;

/** One limited chat, as its list names it */
export interface LimitCardEntry {
  session: Session;
  title: string;
  projectName?: string;
  /** Set for a chat on another machine: its switch is on that machine */
  tag?: Tag;
  /** Opens the chat; absent inside the chat itself */
  onOpen?: () => void;
}

const keyOf = (session: Pick<Session, "id">, machine: string) =>
  `${machine}|${session.id}`;

/**
 * Every limited chat in `entries` as "reached its limit" cards (Labs'
 * limitCard): one per limit event, the soonest reset first. Nothing when
 * none is limited
 */
export function LimitCards({
  entries,
  className,
}: {
  entries: LimitCardEntry[];
  className?: string;
}) {
  const now = useLimitClock(
    entries.map((e) => e.session.limited_until),
    CLOCK_MS
  );
  const groups = useMemo(() => {
    const byKey = new Map(
      entries.map((e) => [keyOf(e.session, e.tag?.target ?? ""), e])
    );
    return groupLimits(
      entries.map((e) => ({ session: e.session, machine: e.tag?.target })),
      now
    ).map((group) => ({
      group,
      entries: group.items
        .map((i) => byKey.get(keyOf(i.session, i.machine ?? "")))
        .filter((e): e is LimitCardEntry => !!e),
    }));
  }, [entries, now]);
  if (!groups.length) return null;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {groups.map(({ group, entries: chats }) => (
        <LimitCard key={group.key} group={group} chats={chats} now={now} />
      ))}
    </div>
  );
}

/**
 * Turns "continue when it resets" on or off for every chat given, through
 * each chat's own resume route (the owner's alone: a chat's request is
 * refused there)
 */
function useContinueSwitch(sessions: Session[]) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const set = async (on: boolean) => {
    const todo = sessions.filter(
      (s) => (s.resume_policy === "at_reset") !== on
    );
    if (!todo.length) return;
    setPending(true);
    try {
      const results = await Promise.all(
        todo.map(async (s) => {
          const res = await fetchAsUser(`/api/sessions/${s.id}/resume`, {
            method: on ? "POST" : "DELETE",
            headers: on ? { "Content-Type": "application/json" } : undefined,
            body: on ? JSON.stringify({ when: "reset" }) : undefined,
          });
          if (res.ok) return null;
          const body = (await res.json().catch(() => null)) as {
            error?: string;
            reason?: string;
          } | null;
          return resumeErrorText(res.status, body);
        })
      );
      const failed = results.find((r) => r !== null);
      if (failed) toast.error(failed);
    } catch {
      toast.error("Couldn't change Continue when it resets");
    } finally {
      setPending(false);
      queryClient.invalidateQueries({ queryKey: sessionKeys.list() });
      for (const s of todo)
        queryClient.invalidateQueries({ queryKey: queueKeys.session(s.id) });
    }
  };
  return { set, pending };
}

/**
 * Labs' AI accounts: the account these chats could carry on under, the
 * first another account not at a limit and not signed out; none when the
 * flag is off or there's one account
 */
function useCarryOnAccount(sessions: Session[]): AiAccount | null {
  const accounts = useAccountChoice();
  if (!accounts || !sessions.length) return null;
  const others = otherAccountsOf(sessions[0]);
  for (const other of others) {
    if (other.limited) continue;
    const account = accounts.find((a) => a.id === other.id);
    if (account && account.signedIn !== "no") return account;
  }
  return null;
}

/**
 * "Work has room (5-hour 8%, week 21%)…" and Carry on with Work: each chat
 * moves to that account (the same conversation, a restart) and then gets
 * its "continue" now, through the existing resume route. Asked each time:
 * nothing switches by itself
 */
function CarryOn({
  account,
  chats,
}: {
  account: AiAccount;
  chats: LimitCardEntry[];
}) {
  const queryClient = useQueryClient();
  const { data: usage } = useAccountUsage(account.id);
  const [sending, setSending] = useState(false);
  const room = usageWords(usage, "room");
  const many = chats.length > 1;

  const carryOn = async () => {
    if (sending) return;
    setSending(true);
    try {
      for (const chat of chats) {
        const moved = await switchChatAccount(chat.session.id, account.id);
        if ("busy" in moved) {
          toast.error(`${chat.title}: ${moved.error}`);
          continue;
        }
        // Inside the chat: its terminal attaches to the restarted Claude
        if (!chat.onOpen) announceRestarted(moved.session);
        const res = await fetchAsUser(
          `/api/sessions/${chat.session.id}/resume`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ when: "now" }),
          }
        );
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
            reason?: string;
          } | null;
          toast.error(`${chat.title}: ${resumeErrorText(res.status, body)}`);
        }
      }
      toast(
        many
          ? `${chats.length} chats carry on with ${account.label}`
          : `Carrying on with ${account.label}`
      );
    } catch (e) {
      toast.error(
        e instanceof Error
          ? e.message
          : `Couldn't carry on with ${account.label}`
      );
    } finally {
      setSending(false);
      refreshAccounts(queryClient);
      for (const c of chats)
        queryClient.invalidateQueries({
          queryKey: queueKeys.session(c.session.id),
        });
    }
  };

  return (
    <>
      <p className="text-foreground/90 mt-1 text-[14px] leading-snug">
        <b className="font-semibold">{account.label} has room</b>
        {room && <span className="text-muted-foreground"> ({room})</span>}.{" "}
        {many
          ? "Each chat picks up its same conversation, with everything it knows so far."
          : "It picks up this same conversation, with everything it knows so far."}
      </p>
      <button
        type="button"
        onClick={() => void carryOn()}
        disabled={sending}
        className="pill pill-primary mt-1 h-[44px] w-full touch-manipulation rounded-[22px] active:opacity-80 disabled:opacity-50"
      >
        {sending ? (
          <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
        ) : (
          <Repeat aria-hidden className="h-4 w-4" />
        )}
        Carry on with {account.label}
      </button>
    </>
  );
}

function LimitCard({
  group,
  chats,
  now,
}: {
  group: LimitGroup<Session>;
  chats: LimitCardEntry[];
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const first = chats[0];
  const remote = first?.tag;
  const sessions = chats.map((c) => c.session);
  const on = continueAllOn(sessions);
  const toggle = useContinueSwitch(sessions);
  const carryOnWith = useCarryOnAccount(sessions);
  if (!first) return null;
  const many = chats.length > 1;
  const title = groupTitle(chats.length, first.title, group.until, now);
  const switchLabel = many
    ? "Continue all when it resets"
    : "Continue when it resets";

  return (
    <div
      role="group"
      aria-label={title}
      data-limit-card={many ? "group" : "one"}
      className="bg-card flex flex-col gap-1.5 rounded-[22px] border border-[rgba(91,84,153,0.28)] px-3.5 py-3 dark:border-[rgba(165,160,210,0.30)]"
    >
      <span className="text-muted-foreground flex w-full min-w-0 items-center gap-2 text-[13px]">
        <Hourglass
          aria-hidden
          className={cn("h-4 w-4 flex-none", LIMIT_TEXT_CLASS)}
        />
        <span className={cn("font-semibold", LIMIT_TEXT_CLASS)}>
          Usage limit
        </span>
        {!many && first.projectName && (
          <span className="min-w-0 flex-1 truncate">· {first.projectName}</span>
        )}
        {remote && <MachineTag tag={remote} className="ml-auto" />}
      </span>
      <span className="t-head w-full text-[17px] leading-snug">{title}</span>
      <span className="text-foreground/75 tabular-nums">
        {resetLine(group.until, now)}
      </span>
      {!remote && carryOnWith && (
        <CarryOn account={carryOnWith} chats={chats} />
      )}

      {remote ? (
        <span className="text-muted-foreground text-[13px]">
          Open it on {remote.name} to continue it when it resets
        </span>
      ) : (
        <label className="mt-1 flex min-h-[44px] items-center gap-3">
          <span className="min-w-0 flex-1">
            <span className="block text-[15px]">{switchLabel}</span>
            <span className="text-muted-foreground block text-[13px]">
              {many ? "Each chat gets" : "Sends"} &ldquo;continue&rdquo; once,
              within 2 minutes of the reset, if still waiting at the limit
            </span>
          </span>
          <Switch
            checked={on}
            disabled={toggle.pending}
            aria-label={switchLabel}
            onCheckedChange={(next) => void toggle.set(next)}
          />
        </label>
      )}

      {!many && first.onOpen && (
        <div className="mt-1 flex">
          <button
            type="button"
            onClick={first.onOpen}
            className="pill pill-secondary pill-sm h-[44px] touch-manipulation rounded-[22px] px-4 active:opacity-80"
          >
            Open chat
          </button>
        </div>
      )}

      {many && (
        <>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="text-muted-foreground mt-1 flex min-h-[44px] items-center gap-1.5 self-start text-[14px] active:opacity-70"
          >
            <ChevronDown
              aria-hidden
              className={cn(
                "h-4 w-4 transition-transform",
                open && "rotate-180"
              )}
            />
            {open ? "Hide the chats" : `Show the ${chats.length} chats`}
          </button>
          {open && (
            <GroupCard aria-label="Chats at this limit">
              {chats.map((c) => (
                <div key={c.session.id} className="row w-full">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">
                      {c.title}
                    </span>
                    {c.projectName && (
                      <span className="text-muted-foreground block truncate text-[13px]">
                        {c.projectName}
                      </span>
                    )}
                  </span>
                  {c.onOpen && (
                    <button
                      type="button"
                      onClick={c.onOpen}
                      className="pill pill-secondary pill-sm shrink-0 touch-manipulation px-3 active:opacity-80"
                    >
                      Open chat
                    </button>
                  )}
                </div>
              ))}
            </GroupCard>
          )}
        </>
      )}
    </div>
  );
}
