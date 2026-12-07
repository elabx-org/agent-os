"use client";

import { ChevronDown } from "lucide-react";
import type { Session } from "@/lib/db";
import { isHandoffAgent } from "@/lib/handoff-types";
import { cn } from "@/lib/utils";
import { useClaudeState } from "@/hooks/useClaudeState";
import { Avatar, agentAvatar, agentName } from "@/components/a/Avatar";
import { subagentSummary } from "@/lib/claude-models";
import { currentModel } from "./switch-model";
import { sessionAccountOf, useAccountChoice } from "@/data/ai-accounts";
import { AccountTile, accountTone } from "@/components/Accounts/AccountBits";

/** The sessions the sheet can switch: Claude, Codex, Gemini */
export function canSwitch(session: Session | null | undefined): boolean {
  return !!session && isHandoffAgent(session.agent_type || "claude");
}

/**
 * "Claude · Fable 5.2 · sub-agents Opus 5.5": the agent and, for Claude, the
 * model it runs (its status line's name, else sessions.model) and its
 * sub-agents' model, always, so neither is a surprise; other agents by
 * their stored model when they have one
 */
export function useModelLabel(session: Session): string {
  const parts = useModelParts(session);
  return [agentName(session.agent_type || "claude"), ...parts].join(" · ");
}

/**
 * The same without the agent: ["Fable 5.2", "sub-agents Opus 5.5"] for
 * Claude, [model] or [] for the others; [] without a session
 */
export function useModelParts(session: Session | null | undefined): string[] {
  const type = session?.agent_type || "claude";
  const claude = !!session && type === "claude";
  const { status, transcriptModel } = useClaudeState(session?.id, claude);
  if (!session) return [];
  if (!claude) return session.model ? [session.model] : [];
  const model = currentModel(
    status?.model ?? transcriptModel,
    session.model
  ).label;
  const subagents = subagentSummary(
    session.subagent_model,
    session.subagent_own_first
  );
  return [model, subagents].filter((p): p is string => !!p);
}

/**
 * "· Fable 5.2 · sub-agents Opus 5.5" after a crumb, where the chip has no
 * room (the terminal's one-line header): the models are still said, and a
 * tap opens Agent and model
 */
export function ModelCrumb({
  session,
  onOpen,
}: {
  session: Session;
  onOpen: () => void;
}) {
  const parts = useModelParts(session);
  if (parts.length === 0) return null;
  return (
    <>
      <span aria-hidden className="text-muted-foreground">
        ·
      </span>
      <button
        type="button"
        onClick={onOpen}
        aria-haspopup="dialog"
        aria-label={`Agent and model: ${parts.join(", ")}`}
        className="text-muted-foreground hover:text-foreground relative min-w-0 shrink-[2] truncate after:absolute after:inset-x-0 after:-inset-y-3 after:content-['']"
      >
        {parts.join(" · ")}
      </button>
    </>
  );
}

export interface ModelChipProps {
  session: Session;
  open: boolean;
  onOpen: () => void;
  className?: string;
}

/**
 * The header chip "[C] Claude · Opus 5.5 ⌄" (N-Switch) that opens the
 * SwitchSheet; the model from readClaudeState().status.model when live,
 * else sessions.model. With Labs' AI accounts on and two or more, a Claude
 * chat's account after it: "Claude · Fable 5.2 · [W] Work"
 */
export function ModelChip({
  session,
  open,
  onOpen,
  className,
}: ModelChipProps) {
  const label = useModelLabel(session);
  const accounts = useAccountChoice();
  const account = accounts ? sessionAccountOf(session) : null;
  const spoken = (account ? `${label} · ${account.label}` : label).replaceAll(
    " · ",
    ", "
  );
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`Agent and model: ${spoken}`}
      className={cn(
        "chip hover:text-foreground relative min-w-[64px] shrink pr-2.5 pl-1.5 transition-shadow",
        // A 44pt touch around the 30px chip
        "after:absolute after:inset-x-0 after:-inset-y-[7px] after:content-['']",
        open && "text-foreground shadow-[0_0_0_1.5px_hsl(var(--meter))]",
        className
      )}
    >
      <Avatar
        {...agentAvatar(session.agent_type)}
        size="sm"
        className="h-[18px] w-[18px] rounded-[5px] text-[10px]"
      />
      <span className="min-w-0 truncate">{label}</span>
      {account && (
        <>
          <span aria-hidden className="text-muted-foreground shrink-0">
            ·
          </span>
          <AccountTile
            label={account.label}
            tone={accountTone(account.id, accounts)}
            size="xs"
            className="shrink-0"
          />
          <span className="max-w-[8rem] shrink-0 truncate">
            {account.label}
          </span>
        </>
      )}
      <ChevronDown
        aria-hidden
        className="h-3.5 w-3.5 shrink-0 opacity-70"
        strokeWidth={2.2}
      />
    </button>
  );
}
