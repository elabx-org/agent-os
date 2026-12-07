"use client";

import { useEffect, useState } from "react";
import { useSnapshot } from "valtio";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ChevronRight, Info, KeyRound, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Toggle } from "@/components/Settings/SettingGroup";
import {
  accountKeys,
  addAccount,
  defaultForNewChats,
  makeDefaultAccount,
  refreshAccounts,
  startSignIn,
  useAccountUsage,
  useAiAccounts,
  usageFigures,
} from "@/data/ai-accounts";
import { LABEL_MAX } from "@/lib/ai-accounts/types";
import { requestOpenSession } from "@/lib/bg-send";
import { runNav } from "@/lib/nav-actions";
import {
  accountAddStore,
  closeAddAccount,
  type AccountAddState,
} from "@/stores/accountAdd";
import { mobileNavStore } from "@/stores/mobileNav";
import { cn } from "@/lib/utils";

/** How often step 2 asks whether the account is signed in yet */
const POLL_MS = 3000;

const STEPS = ["Name it", "Sign in", "Done"] as const;

function Stepper({ step }: { step: 1 | 2 | 3 }) {
  return (
    <ol className="grid grid-cols-3 gap-2" aria-label={`Step ${step} of 3`}>
      {STEPS.map((name, i) => {
        const n = i + 1;
        return (
          <li
            key={name}
            aria-current={n === step ? "step" : undefined}
            className={cn(
              "flex flex-col gap-1.5 text-[12px]",
              n === step ? "text-foreground" : "text-muted-foreground"
            )}
          >
            <span
              aria-hidden
              className={cn(
                "h-[3px] rounded-full",
                n < step
                  ? "bg-emerald-500"
                  : n === step
                    ? "bg-primary"
                    : "bg-foreground/10"
              )}
            />
            {n} {name}
          </li>
        );
      })}
    </ol>
  );
}

const BUTTON = "pill pill-sm touch-manipulation active:opacity-80";

/**
 * Settings → AI accounts' Add account (Labs' accounts): name it, sign in
 * with Claude's own /login in the app's terminal, done. A sheet on touch,
 * a dialog with a mouse. Its state is in stores/accountAdd.ts, so it is
 * where it was when the owner comes back from the terminal
 */
export function AddAccountFlow() {
  const state = useSnapshot(accountAddStore);
  // The closed Duo's web column stays beside the sheet, as other sheets do
  const { railWidth } = useSnapshot(mobileNavStore);
  return (
    <Dialog open={state.open} onOpenChange={(o) => !o && closeAddAccount()}>
      <DialogContent
        className="gap-3.5 sm:max-w-[560px]"
        data-beside-column={railWidth > 0 ? "" : undefined}
        style={
          railWidth > 0
            ? { right: railWidth, width: "auto", maxWidth: "none" }
            : undefined
        }
      >
        {state.open && <FlowBody state={state} />}
      </DialogContent>
    </Dialog>
  );
}

function FlowBody({ state }: { state: Readonly<AccountAddState> }) {
  const label = state.account?.label ?? "";
  const title =
    state.step === 1
      ? "Add an account"
      : state.step === 2
        ? `Sign in to ${label}`
        : `${label} is ready`;
  return (
    <>
      <DialogTitle className="pr-10 text-[18px] font-semibold">
        {title}
      </DialogTitle>
      <DialogDescription className="sr-only">
        Add a Claude sign-in: name it, sign in with Claude&apos;s own /login,
        done
      </DialogDescription>
      <Stepper step={state.step} />
      {state.step === 1 && <NameStep />}
      {state.step === 2 && <SignInStep state={state} />}
      {state.step === 3 && <DoneStep state={state} />}
    </>
  );
}

function NameStep() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = async () => {
    const label = name.trim();
    if (!label || busy) return;
    setBusy(true);
    setError(null);
    try {
      const account = await addAccount(label);
      refreshAccounts(queryClient);
      accountAddStore.account = { id: account.id, label: account.label };
      accountAddStore.step = 2;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't add the account");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void next();
      }}
    >
      <label className="flex flex-col gap-1.5">
        <span className="text-muted-foreground text-[13px]">Name it</span>
        <Input
          autoFocus
          value={name}
          maxLength={LABEL_MAX}
          onChange={(e) => setName(e.target.value)}
          placeholder="Work"
          className="h-11 rounded-xl text-[16px] md:text-[15px]"
        />
      </label>
      <p className="text-muted-foreground flex items-start gap-2 text-[13px]">
        <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        Only you see this name. It tells your accounts apart in chats and in
        usage.
      </p>
      {error && <p className="text-[13px] text-red-500">{error}</p>}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={closeAddAccount}
          className={cn(BUTTON, "pill-secondary")}
        >
          Cancel
        </button>
        <span className="flex-1" />
        <button
          type="submit"
          disabled={!name.trim() || busy}
          className={cn(BUTTON, "pill-primary disabled:opacity-50")}
        >
          {busy ? (
            <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
          ) : null}
          Next
          <ChevronRight aria-hidden className="h-4 w-4" />
        </button>
      </div>
    </form>
  );
}

function SignInStep({ state }: { state: Readonly<AccountAddState> }) {
  const queryClient = useQueryClient();
  const { data: accounts } = useAiAccounts();
  const account = accounts?.find((a) => a.id === state.account?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opened = !!state.signInSessionId;

  // Asks again every few seconds until Claude's login file is there
  useEffect(() => {
    const timer = window.setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: accountKeys.all });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [queryClient]);
  useEffect(() => {
    if (account?.signedIn === "yes") accountAddStore.step = 3;
  }, [account?.signedIn]);

  const openTerminal = async () => {
    if (!state.account || busy) return;
    setBusy(true);
    setError(null);
    try {
      const session = await startSignIn(state.account.id);
      accountAddStore.signInSessionId = session.id;
      // Settings closes so the terminal shows; the flow waits here
      runNav("closeSettings");
      requestOpenSession(session);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Couldn't open the sign-in terminal"
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="bg-foreground/[0.05] rounded-2xl px-3.5 py-3 text-[14px] leading-snug">
        Type <b>/login</b> and follow Claude&apos;s steps. You sign in on
        Claude&apos;s own page, so AgentOS never sees your password.
      </p>
      <ol className="text-muted-foreground flex list-decimal flex-col gap-1 pl-5 text-[13px]">
        <li>Open the sign-in terminal. Settings closes while you use it.</li>
        <li>In the terminal, type /login and finish on Claude&apos;s page.</li>
        <li>Come back to Settings, AI accounts: this goes on by itself.</li>
      </ol>
      {error && <p className="text-[13px] text-red-500">{error}</p>}
      <button
        type="button"
        onClick={openTerminal}
        disabled={busy}
        className={cn(
          BUTTON,
          opened ? "pill-secondary" : "pill-primary",
          "disabled:opacity-50"
        )}
      >
        {busy ? (
          <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
        ) : (
          <KeyRound aria-hidden className="h-4 w-4" />
        )}
        {opened
          ? "Open the sign-in terminal again"
          : "Open the sign-in terminal"}
      </button>
      <div className="flex items-center gap-2.5">
        <Loader2
          aria-hidden
          className="text-muted-foreground h-4 w-4 shrink-0 animate-spin"
        />
        <span
          role="status"
          className="text-foreground/80 min-w-0 flex-1 text-[13.5px]"
        >
          Waiting for you to finish signing in
        </span>
        {account?.signedIn === "unknown" && (
          // The Mac keeps Claude's sign-in in the Keychain: nothing to see
          <button
            type="button"
            onClick={() => (accountAddStore.step = 3)}
            className={cn(BUTTON, "pill-secondary")}
          >
            I&apos;ve signed in
          </button>
        )}
        <button
          type="button"
          onClick={closeAddAccount}
          className={cn(BUTTON, "pill-secondary")}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function DoneStep({ state }: { state: Readonly<AccountAddState> }) {
  const queryClient = useQueryClient();
  const { data: accounts } = useAiAccounts();
  const id = state.account?.id ?? "";
  const label = state.account?.label ?? "";
  const account = accounts?.find((a) => a.id === id);
  const others = accounts?.filter((a) => a.id !== id) ?? [];
  const current = defaultForNewChats(others);
  const { data: usage } = useAccountUsage(id);
  const plan = usageFigures(usage)?.plan;
  const [makeDefault, setMakeDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const done = async () => {
    if (busy) return;
    if (makeDefault && !account?.forNewChats) {
      setBusy(true);
      setError(null);
      try {
        await makeDefaultAccount(id);
      } catch (e) {
        setError(
          e instanceof Error ? e.message : "Couldn't make it the default"
        );
        setBusy(false);
        return;
      }
      setBusy(false);
    }
    refreshAccounts(queryClient);
    closeAddAccount();
  };

  return (
    <div className="flex flex-col gap-3">
      <span
        aria-hidden
        className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
      >
        <Check className="h-6 w-6" strokeWidth={2.6} />
      </span>
      <div className="flex flex-col items-center gap-1 text-center">
        <span className="text-[17px] font-semibold">Signed in</span>
        <span className="text-muted-foreground text-[14px]">
          {[label, plan && `${plan} plan`].filter(Boolean).join(" · ")}.
          {current &&
            ` It uses the same history, memory, skills and settings as ${current.label}.`}
        </span>
      </div>
      {!account?.forNewChats && (
        <label className="flex min-h-[44px] items-center gap-3 px-0.5">
          <span className="min-w-0 flex-1 text-[15px]">
            Make {label} the default for new chats
          </span>
          <Toggle
            checked={makeDefault}
            onCheckedChange={setMakeDefault}
            aria-label={`Make ${label} the default for new chats`}
          />
        </label>
      )}
      {error && <p className="text-[13px] text-red-500">{error}</p>}
      <div className="flex items-center">
        <span className="flex-1" />
        <button
          type="button"
          onClick={done}
          disabled={busy}
          className={cn(BUTTON, "pill-primary disabled:opacity-50")}
        >
          {busy ? (
            <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
          ) : (
            <Check aria-hidden className="h-4 w-4" />
          )}
          Done
        </button>
      </div>
    </div>
  );
}
