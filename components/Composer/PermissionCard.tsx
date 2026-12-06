"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Ban, Loader2, Lock, ShieldOff, SquareTerminal } from "lucide-react";
import { confirmAction } from "@/components/ui/confirm";
import { useAnswerPrompt } from "@/data/prompts/queries";
import { useAgentActions } from "@/hooks/useAgentActions";
import { usePermissionMode } from "@/hooks/usePermissionMode";
import { timeAgo } from "@/lib/agent-state";
import { haptic } from "@/lib/haptics";
import {
  blockedText,
  fullAccessNote,
  KIND_STYLE,
  latestBlocked,
  shortLabel,
  splitOptions,
  toolSummary,
} from "@/lib/permission-card";
import { restartSession } from "@/lib/restart-session";
import { cn } from "@/lib/utils";
import type { Session } from "@/lib/db";
import type { ClaudeTool } from "@/lib/claude-state";
import type { PermissionPrompt, PromptOption } from "@/lib/permission-prompt";

/**
 * A permission request waiting for the user: from Claude's hook state
 * (chat) and/or the prompt on screen (inbox); at least one is set.
 */
export interface PendingPermission {
  tool: ClaudeTool | null;
  prompt: PermissionPrompt | null;
}

export interface PermissionCardProps {
  session: Session;
  permission: PendingPermission;
  onAnswered?: () => void;
  /**
   * As the Inbox card's variants; "full" by default. "now": Now's one line,
   * the command with Allow and Deny beside it (the full card is in Needs
   * you and the session). "ask": Needs you's card, which says the request
   * itself: only Allow, Always allow and Deny as pills
   */
  variant?: "full" | "card" | "page" | "now" | "ask";
  /** "ask" as a page's detail (Open-Now): full-size 44px pills */
  large?: boolean;
  /**
   * Opens the session: "More…" on the compact card, and "Answer in
   * terminal" when only the hook saw the request (nothing to answer here)
   */
  onOpen?: () => void;
  /**
   * Sent with the answer (the Work panel's card): the server answers only
   * while this same prompt is on screen, so a stale tap can't land on
   * another one
   */
  fingerprint?: string | null;
  /** "work": the Work panel's card, so the answer shows in its Answered */
  via?: "work";
}

// Without the hook's time, attempts this recent count as on this request
const LOOKBACK_MS = 10 * 60_000;
// An agent can try in the moment before the hook writes the request
const HOOK_SLACK_MS = 5_000;

// Never mid-turn: the relaunch takes the pending full access
const restartForFullAccess = (session: Session) =>
  restartSession(session, {
    whenIdle: true,
    message:
      "Claude starts again in the same conversation, with full access. It won't restart in the middle of a turn.",
  });

const ANSWER =
  "flex min-h-[44px] min-w-0 touch-manipulation items-center gap-1.5 rounded-xl px-3 text-[13px] font-semibold disabled:opacity-60";
// Small to look at, the size of a finger to press
const LINK =
  "relative inline-flex min-h-6 items-center gap-1.5 text-xs font-medium after:absolute after:-inset-x-2 after:-inset-y-2.5 after:content-[''] active:opacity-70";

/**
 * Allow / Deny / Switch to full access, the lock note and blocked attempts.
 * The answers are the user's alone: agents are refused by the server, and
 * what they tried shows under the buttons.
 */
export function PermissionCard({
  session,
  permission,
  onAnswered,
  variant = "full",
  large,
  onOpen,
  fingerprint,
  via,
}: PermissionCardProps) {
  const { tool, prompt } = permission;
  const card = variant === "card";
  const menu = !!prompt?.menu;
  const { answer, answering, error } = useAnswerPrompt(session.id, via);

  const [lookback] = useState(() => Date.now() - LOOKBACK_MS);
  const since = tool?.at ? tool.at - HOOK_SLACK_MS : lookback;
  const { actions } = useAgentActions(session.id, { since });
  const blocked = latestBlocked(actions, since);

  const mode = usePermissionMode(session.id);
  const claude = (session.agent_type || "claude") === "claude";
  const [switched, setSwitched] = useState<ReturnType<
    typeof fullAccessNote
  > | null>(null);
  const note =
    switched ??
    (mode.state?.pending === "bypassPermissions"
      ? fullAccessNote({ appliedNow: false, needsRestart: true }, claude)
      : null);
  // Full access doesn't skip Claude Code's own menu
  const canSwitch = !menu && !note && mode.state?.mode !== "bypassPermissions";

  const choose = async (option: PromptOption) => {
    if (!(await answer(option, fingerprint))) return;
    if (option.kind === "allow" || option.kind === "always") haptic("success");
    onAnswered?.();
  };

  const switchToFullAccess = async () => {
    // The confirm's destructive button gives the warning haptic
    const ok = await confirmAction({
      title: `Switch ${session.name} to full access?`,
      message: "It will never ask, even to delete files.",
      confirmLabel: "Switch to full access",
      destructive: true,
    });
    if (!ok) return;
    const allow = prompt?.options.find((o) => o.kind === "allow");
    try {
      const result = await mode.setMode({
        mode: "bypassPermissions",
        allowPending: true,
        prompt: allow && { index: allow.index, label: allow.label },
      });
      const next = fullAccessNote(result, claude);
      setSwitched(next);
      // The card goes with the answered request, so the toast carries it
      toast(`${session.name}: ${next.text}`, {
        action: next.restart
          ? {
              label: "Restart now",
              onClick: () => restartForFullAccess(session),
            }
          : undefined,
      });
      onAnswered?.();
    } catch {
      // mode.error says why
    }
  };

  const split = prompt ? splitOptions(prompt.options) : null;
  // The full card lists the rest under the main row ("Yes, and don't ask
  // again for…"); the compact one has More…
  const rest =
    prompt && split && !card
      ? prompt.options.filter((o) => !split.main.includes(o))
      : [];
  const summary = tool ? toolSummary(tool) : "";
  const busy = answering !== null || mode.setting;

  const answerButton = (option: PromptOption, wide: boolean) => (
    <button
      key={`${option.index}-${option.label}`}
      type="button"
      title={option.label}
      disabled={busy}
      onClick={() => choose(option)}
      className={cn(
        ANSWER,
        wide ? "w-full text-left" : "flex-1 justify-center",
        KIND_STYLE[option.kind],
        variant === "page" && option.kind === "deny" && "text-red-400"
      )}
    >
      {answering === option.index && (
        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
      )}
      <span className={wide ? "line-clamp-2" : "truncate"}>
        {wide ? option.label : shortLabel(option)}
      </span>
    </button>
  );

  if (variant === "now" && prompt && split)
    return (
      <div className="grid gap-1.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="text-foreground/90 nx-code line-clamp-2 min-w-0 flex-1 font-mono text-[13px] break-words">
            {prompt.detail?.split("\n")[0] || summary || prompt.question}
          </span>
          {split.main.map((option) => (
            <button
              key={`${option.index}-${option.label}`}
              type="button"
              title={option.label}
              disabled={busy}
              onClick={() => choose(option)}
              className={cn(
                "pill pill-sm max-w-[9rem] shrink-0 touch-manipulation disabled:opacity-60",
                option.kind === "allow"
                  ? "pill-primary active:opacity-80"
                  : "pill-secondary active:bg-accent"
              )}
            >
              {answering === option.index && (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              )}
              <span className="truncate">{shortLabel(option)}</span>
            </button>
          ))}
        </div>
        {blocked && (
          <p className="text-muted-foreground/80 flex items-start gap-1.5 text-xs leading-snug">
            <Ban className="mt-px h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {blockedText(blocked)} · {timeAgo(blocked.at)}
            </span>
          </p>
        )}
        {error && <p className="text-xs text-red-400">{error}</p>}
      </div>
    );

  if (variant === "ask" && prompt && split) {
    const always = prompt.options.find((o) => o.kind === "always");
    const row =
      always && split.main[0]?.kind === "allow" && !split.main.includes(always)
        ? [split.main[0], always, ...split.main.slice(1)]
        : split.main;
    // A question (E-NeedsYou's first card): the first answer leads and
    // Open sits after the answers
    const question = !row.some((o) => o.kind === "allow" || o.kind === "deny");
    return (
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">
        <div className="mt-1 flex min-w-0 flex-wrap gap-2">
          {row.map((option, i) => (
            <button
              key={`${option.index}-${option.label}`}
              type="button"
              title={option.label}
              disabled={busy}
              onClick={() => choose(option)}
              className={cn(
                "pill min-w-0 touch-manipulation disabled:opacity-60",
                !large && "pill-sm",
                option.kind === "deny" ? "shrink-0" : "flex-auto",
                option.kind === "allow" || (question && i === 0)
                  ? "pill-primary active:opacity-80"
                  : "pill-secondary active:bg-accent"
              )}
            >
              {answering === option.index && (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              )}
              <span className="truncate">
                {option.kind === "always" ? "Always allow" : shortLabel(option)}
              </span>
            </button>
          ))}
          {question && onOpen && (
            <button
              type="button"
              onClick={onOpen}
              className={cn(
                "pill pill-secondary active:bg-accent shrink-0 touch-manipulation",
                !large && "pill-sm"
              )}
            >
              Open
            </button>
          )}
        </div>
        {blocked && (
          <p className="text-muted-foreground/80 flex items-start gap-1.5 text-xs leading-snug">
            <Ban className="mt-px h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {blockedText(blocked)} · {timeAgo(blocked.at)}
            </span>
          </p>
        )}
        {error && <p className="text-xs text-red-400">{error}</p>}
      </div>
    );
  }

  return (
    <div className="@container grid gap-2.5">
      {menu && prompt?.title && (
        <p className={cn("text-sm font-medium", card && "line-clamp-2")}>
          {prompt.title}
        </p>
      )}
      {!card && prompt?.description && (
        <p className="text-muted-foreground line-clamp-4 text-sm whitespace-pre-line">
          {prompt.description}
        </p>
      )}
      {prompt?.detail ? (
        <pre
          className={cn(
            "bg-background nx-raw font-mono text-xs whitespace-pre-wrap",
            card
              ? "border-border line-clamp-3 rounded-[9px] border px-2.5 py-2 break-all"
              : "max-h-40 overflow-auto rounded-lg px-3 py-2 leading-relaxed"
          )}
        >
          {prompt.detail}
        </pre>
      ) : (
        summary && (
          <p className="bg-background nx-raw truncate rounded-lg px-3 py-2 font-mono text-xs">
            {summary}
          </p>
        )
      )}
      {prompt?.question && !(card && prompt.detail) && (
        <p className={cn("text-sm", card ? "line-clamp-2" : "font-medium")}>
          {prompt.question}
        </p>
      )}

      {/* Claude Code's own menu allows nothing: it only has to be answered */}
      <p className="bg-foreground/[0.04] text-muted-foreground flex items-start gap-2 rounded-xl px-2.5 py-2 text-[13px] leading-snug">
        <Lock className="mt-px h-4 w-4 shrink-0 text-amber-400" />
        {menu
          ? card
            ? "Only you can answer this."
            : "Only you can answer this. It is Claude Code's own menu; its other keys are in the terminal."
          : card
            ? "Only you can allow this."
            : "Only you can allow this. Agents can answer questions, not permission requests."}
      </p>

      {prompt && split ? (
        <>
          <div className="flex gap-2 @max-[380px]:flex-col">
            {split.main.map((option) => answerButton(option, false))}
          </div>
          {rest.length > 0 && (
            <div className="flex flex-col gap-2">
              {rest.map((option) => answerButton(option, true))}
            </div>
          )}
        </>
      ) : (
        onOpen && (
          <button
            type="button"
            onClick={onOpen}
            className={cn(ANSWER, "border-border justify-center border")}
          >
            <SquareTerminal className="h-4 w-4" />
            Answer in terminal
          </button>
        )
      )}

      {(canSwitch || (card && split?.more && onOpen)) && (
        <div className="flex items-center gap-4 px-0.5">
          {canSwitch && (
            <button
              type="button"
              disabled={busy}
              onClick={switchToFullAccess}
              className={cn(
                LINK,
                "text-red-600 disabled:opacity-60 dark:text-red-400"
              )}
            >
              {mode.setting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldOff className="h-3.5 w-3.5" />
              )}
              Switch to full access
            </button>
          )}
          {card && split?.more && onOpen && (
            <button
              type="button"
              onClick={onOpen}
              className={cn(LINK, "text-muted-foreground ml-auto")}
            >
              More…
            </button>
          )}
        </div>
      )}

      {note && (
        <p className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 px-0.5 text-xs">
          <ShieldOff className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" />
          {note.text}
          {note.restart && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => restartForFullAccess(session)}
                className={cn(LINK, "text-foreground")}
              >
                Restart now
              </button>
            </>
          )}
        </p>
      )}

      {blocked && (
        <p className="text-muted-foreground/80 flex items-start gap-1.5 px-0.5 text-xs leading-snug">
          <Ban className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>
            {blockedText(blocked)} · {timeAgo(blocked.at)}
          </span>
        </p>
      )}

      {(error || mode.error) && (
        <p className="text-xs text-red-400">{error ?? mode.error}</p>
      )}
    </div>
  );
}
