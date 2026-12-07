"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Check,
  KeyRound,
  Layers,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Repeat,
  Trash2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { confirmAction } from "@/components/ui/confirm";
import {
  AccountMeters,
  AccountTile,
  DefaultBadge,
  accountTone,
} from "@/components/Accounts/AccountBits";
import { AddAccountFlow } from "@/components/Accounts/AddAccountFlow";
import {
  makeDefaultAccount,
  refreshAccounts,
  removeAccount,
  renameAccount,
  useAccountUsage,
  useAiAccounts,
  usageFigures,
  type ChatOnAccount,
} from "@/data/ai-accounts";
import { useViewport } from "@/hooks/useViewport";
import type { AiAccount } from "@/lib/ai-accounts/types";
import { LABEL_MAX } from "@/lib/ai-accounts/types";
import { startAddAccount, startSignInAgain } from "@/stores/accountAdd";
import { cn } from "@/lib/utils";

/** "2 accounts" for the Settings list */
export function accountsSummary(
  accounts: readonly unknown[] | undefined
): string | undefined {
  if (!accounts) return undefined;
  return accounts.length === 1 ? "1 account" : `${accounts.length} accounts`;
}

const GUTTERS =
  "mr-[var(--settings-gutter-r,20px)] ml-[var(--settings-gutter-l,20px)]";

const BUTTON =
  "pill pill-sm pill-secondary h-9 touch-manipulation gap-1.5 px-3 active:opacity-80 disabled:opacity-50";

function Note({ children, tone }: { children: ReactNode; tone?: "error" }) {
  return (
    <p
      className={cn(
        "px-[calc(var(--settings-gutter-l,20px)+4px)] text-[13px]",
        tone === "error" ? "text-red-500" : "text-muted-foreground"
      )}
    >
      {children}
    </p>
  );
}

/** "Shared by every account: …" */
function SharedNote() {
  return (
    <div
      className={cn(
        GUTTERS,
        "bg-card flex items-start gap-2.5 rounded-2xl px-3.5 py-3 text-[14px]"
      )}
    >
      <Layers aria-hidden className="text-primary mt-0.5 h-4 w-4 shrink-0" />
      <span>
        <b className="font-semibold">Shared by every account:</b>{" "}
        <span className="text-muted-foreground">
          history, memory, skills and settings. Only the Claude sign-in differs.
        </span>
      </span>
    </div>
  );
}

/**
 * Settings → AI accounts (Labs' "Several AI accounts"): each Claude
 * sign-in with its plan, whether it is signed in and its usage; rename,
 * make default, remove; add one in three steps. Touch: the actions behind
 * ⋯; a mouse: buttons on each card
 */
export function AccountsSection() {
  const { data: accounts, error, isLoading } = useAiAccounts();
  const { isTouch, isMobile } = useViewport();
  const compact = isTouch || isMobile;
  // The add flow comes back where it was (stores/accountAdd.ts), but only
  // once the page is up: Settings makes what is already open behind it inert
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  if (isLoading) return null;
  if (error) return <Note tone="error">{error.message}</Note>;
  if (!accounts) return null;

  const add = (
    <button
      type="button"
      onClick={startAddAccount}
      className={cn(
        "pill pill-secondary touch-manipulation active:opacity-80",
        compact ? cn(GUTTERS, "h-11 w-auto") : "pill-sm self-start"
      )}
    >
      <Plus aria-hidden className="h-4 w-4" />
      Add account
    </button>
  );

  return (
    <div className="flex flex-col gap-3 pb-4">
      <Note>
        Claude sign-ins you can pick per chat. New chats start on the default.
      </Note>
      {!compact && <SharedNote />}
      <div className="flex flex-col gap-2.5">
        {accounts.map((account) => (
          <AccountCard
            key={account.id}
            account={account}
            accounts={accounts}
            compact={compact}
          />
        ))}
      </div>
      {accounts.length === 1 && (
        <div
          className={cn(
            GUTTERS,
            "text-muted-foreground flex items-start gap-2.5 px-1 text-[13px]"
          )}
        >
          <Repeat aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Have another Claude plan? Add it, and a chat can carry on there when
          this one runs out.
        </div>
      )}
      {compact ? (
        <>
          {add}
          <SharedNote />
        </>
      ) : (
        <div className={GUTTERS}>{add}</div>
      )}
      {ready && <AddAccountFlow />}
    </div>
  );
}

function signInWords(account: AiAccount): ReactNode {
  if (account.signedIn === "yes")
    return (
      <span className="text-emerald-600 dark:text-emerald-400">Signed in</span>
    );
  if (account.signedIn === "no")
    return (
      <span className="text-amber-600 dark:text-amber-400">Signed out</span>
    );
  return null;
}

function AccountCard({
  account,
  accounts,
  compact,
}: {
  account: AiAccount;
  accounts: AiAccount[];
  compact: boolean;
}) {
  const queryClient = useQueryClient();
  const signedOut = account.signedIn === "no";
  const { data: usage } = useAccountUsage(account.id, !signedOut);
  const plan = usageFigures(usage)?.plan;
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(account.label);
  const [busy, setBusy] = useState<null | "rename" | "default" | "remove">(
    null
  );
  const [failure, setFailure] = useState<string | null>(null);
  const [inUse, setInUse] = useState<ChatOnAccount[] | null>(null);

  const run = async (
    what: "rename" | "default" | "remove",
    work: () => Promise<void>
  ) => {
    setBusy(what);
    setFailure(null);
    try {
      await work();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(null);
      refreshAccounts(queryClient);
    }
  };

  const saveName = () =>
    run("rename", async () => {
      const label = name.trim();
      if (label && label !== account.label)
        await renameAccount(account.id, label);
      setRenaming(false);
    });

  const makeDefault = () =>
    run("default", async () => {
      await makeDefaultAccount(account.id);
    });

  const remove = async () => {
    const ok = await confirmAction({
      title: `Remove ${account.label}?`,
      message:
        "Its sign-in is put aside, not deleted. History, memory, skills and settings stay, shared with your other accounts.",
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!ok) return;
    await run("remove", async () => {
      const result = await removeAccount(account.id);
      if ("chats" in result) setInUse(result.chats);
    });
  };

  const meta = [
    plan && `${plan} plan`,
    signInWords(account),
    account.chats > 0 &&
      `used by ${account.chats} chat${account.chats === 1 ? "" : "s"}`,
  ].filter(Boolean);

  const signInAgain = !account.isDefault && account.dir !== null && (
    <button
      type="button"
      onClick={() => startSignInAgain(account)}
      className={cn(
        "pill pill-primary pill-sm touch-manipulation gap-1.5 active:opacity-80",
        compact ? "h-11 w-full" : "h-9 px-3"
      )}
    >
      <KeyRound aria-hidden className="h-4 w-4" />
      Sign in again
    </button>
  );

  const actions = compact ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${account.label}: more`}
          className="text-muted-foreground active:bg-accent relative -mr-1.5 grid h-9 w-9 shrink-0 place-items-center rounded-full after:absolute after:-inset-1 after:content-['']"
        >
          <MoreHorizontal aria-hidden className="h-5 w-5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuItem
          onSelect={() => {
            setName(account.label);
            setRenaming(true);
          }}
        >
          <Pencil aria-hidden className="h-4 w-4" />
          Rename
        </DropdownMenuItem>
        {!account.forNewChats && (
          <DropdownMenuItem onSelect={() => void makeDefault()}>
            <Check aria-hidden className="h-4 w-4" />
            Make default
          </DropdownMenuItem>
        )}
        {!account.isDefault && (
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => void remove()}
          >
            <Trash2 aria-hidden className="h-4 w-4" />
            Remove
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <span className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
      {signedOut && signInAgain}
      <button
        type="button"
        disabled={!!busy}
        onClick={() => {
          setName(account.label);
          setRenaming(true);
        }}
        className={BUTTON}
      >
        <Pencil aria-hidden className="h-3.5 w-3.5" />
        Rename
      </button>
      {!account.forNewChats && (
        <button
          type="button"
          disabled={!!busy}
          onClick={() => void makeDefault()}
          className={BUTTON}
        >
          {busy === "default" ? (
            <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Check aria-hidden className="h-3.5 w-3.5" />
          )}
          Make default
        </button>
      )}
      {!account.isDefault && (
        <button
          type="button"
          disabled={!!busy}
          onClick={() => void remove()}
          className={cn(BUTTON, "text-red-500")}
        >
          {busy === "remove" ? (
            <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Trash2 aria-hidden className="h-3.5 w-3.5" />
          )}
          Remove
        </button>
      )}
    </span>
  );

  return (
    <section
      aria-label={account.label}
      data-account={account.id}
      className={cn(
        GUTTERS,
        "bg-card flex flex-col gap-3 rounded-[20px] p-3.5"
      )}
    >
      <div className="flex items-center gap-3">
        <AccountTile
          label={account.label}
          tone={accountTone(account.id, accounts)}
          size="md"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          {renaming ? (
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                void saveName();
              }}
            >
              <Input
                autoFocus
                aria-label="Account name"
                value={name}
                maxLength={LABEL_MAX}
                onChange={(e) => setName(e.target.value)}
                className="h-9 min-w-0 flex-1 rounded-lg text-[16px] md:text-[15px]"
              />
              <button
                type="submit"
                disabled={!name.trim() || busy === "rename"}
                className={cn(BUTTON, "pill-primary")}
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setRenaming(false)}
                className={BUTTON}
              >
                Cancel
              </button>
            </form>
          ) : (
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate text-[16px] font-semibold">
                {account.label}
              </span>
              {account.forNewChats && <DefaultBadge />}
            </span>
          )}
          {meta.length > 0 && (
            <span className="text-muted-foreground text-[13px]">
              {meta.map((part, i) => (
                <span key={i}>
                  {i > 0 && " · "}
                  {part}
                </span>
              ))}
            </span>
          )}
        </span>
        {!renaming && actions}
      </div>

      {signedOut ? (
        <>
          <p className="text-foreground/80 text-[14px] leading-snug">
            {account.isDefault
              ? "Claude signed this account out. Open a terminal, start claude and type /login to sign in again; its chats wait until then."
              : "Claude signed this account out. Sign in again to use it; its chats wait until then."}
          </p>
          {compact && signInAgain}
        </>
      ) : (
        <AccountMeters usage={usage} row={!compact} />
      )}

      {inUse && (
        <div className="bg-foreground/[0.05] flex flex-col gap-1 rounded-xl px-3 py-2.5 text-[13px]">
          <span className="font-medium">
            {inUse.length === 1
              ? "A chat is on this account. Move it to another first:"
              : `${inUse.length} chats are on this account. Move them to another first:`}
          </span>
          <ul className="text-muted-foreground list-disc pl-4">
            {inUse.map((c) => (
              <li key={c.id}>{c.name}</li>
            ))}
          </ul>
          <span className="text-muted-foreground">
            In each chat, tap the model chip and choose Switch account.
          </span>
        </div>
      )}
      {failure && <p className="text-[13px] text-red-500">{failure}</p>}
    </section>
  );
}
