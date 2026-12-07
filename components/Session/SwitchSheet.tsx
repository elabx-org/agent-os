"use client";

import { useCallback, useEffect, useState } from "react";
import { useSnapshot } from "valtio";
import { toast } from "sonner";
import { Check, Loader2, X } from "lucide-react";
import type { Session } from "@/lib/db";
import {
  HANDOFF_AGENTS,
  isPaused,
  type ClaudeModel,
  type EffortLevel,
  type HandoffAgent,
  type ModelSwitchResult,
} from "@/lib/handoff-types";
import { isSettled } from "@/lib/settle-types";
import { cn } from "@/lib/utils";
import { haptic } from "@/lib/haptics";
import { registerNavHandlers } from "@/lib/nav-actions";
import { mobileNavStore } from "@/stores/mobileNav";
import { useClaudeState } from "@/hooks/useClaudeState";
import { useHandoff } from "@/hooks/useHandoff";
import { useCliStatus } from "@/data/cli-status";
import { Avatar, agentAvatar, agentName } from "@/components/a/Avatar";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { fetchAsUser, refusalText } from "@/lib/client/user-fetch";
import { sessionAccountOf, useAccountChoice } from "@/data/ai-accounts";
import { AccountSwitch } from "./AccountSwitch";
import {
  currentEffort,
  currentModel,
  currentSubagents,
  effortLabel,
  effortOptions,
  familyPick,
  modelPicks,
  modelRowCaption,
  SUBAGENT_PICKS,
  subagentPickLabel,
  subagentSegment,
  switchAction,
  versionChoices,
  type SubagentPick,
  type VersionChoice,
} from "./switch-model";
import {
  claudeModelFamily,
  subagentModelName,
  subagentScopeName,
} from "@/lib/claude-models";

/**
 * N-Switch "Agent and model": Claude model + effort (between turns, queued
 * as `/model`), the sub-agents' model (a restart, resuming the
 * conversation, as Claude reads it when it starts), and the agent pick, which is a handoff to a new session in
 * the same folder with a summary; this one stays listed, paused.
 */
export interface SwitchSheetProps {
  session: Session;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After a handoff: open the new session */
  onHandedOff?: (newSession: Session) => void;
}

/** The column's sheet id while this is up (close only, as in the mock) */
const SHEET_ID = "switch";

export function SwitchSheet({
  session,
  open,
  onOpenChange,
  onHandedOff,
}: SwitchSheetProps) {
  // The closed Duo's web column stays beside it, its × in reach
  const { railWidth } = useSnapshot(mobileNavStore);
  const beside = railWidth > 0;

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  // The column's × (web and the iOS app's) closes it while it's open
  useEffect(() => {
    if (!open) return;
    // N-Switch: the column shows its close alone
    mobileNavStore.sheet = SHEET_ID;
    const unregister = registerNavHandlers({ closeSheet: close });
    return () => {
      unregister();
      if (mobileNavStore.sheet === SHEET_ID) mobileNavStore.sheet = null;
    };
  }, [open, close]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className={cn(
          "sheet-surface bg-[var(--sheet)] pb-[max(16px,env(safe-area-inset-bottom))]",
          // Half folded (tabletop): on the base, below the hinge, full width
          // so the handoff's details fit above the button
          "[html[data-fold=horizontal]_&]:top-[calc(var(--fold-end)+0.5rem)] [html[data-fold=horizontal]_&]:mx-0 [html[data-fold=horizontal]_&]:max-h-none [html[data-fold=horizontal]_&]:w-auto [html[data-fold=horizontal]_&]:max-w-none",
          // Book pose without the app (globals.css sets left): the right page
          "[html[data-fold=vertical]_&]:right-0 [html[data-fold=vertical]_&]:mx-0 [html[data-fold=vertical]_&]:w-auto [html[data-fold=vertical]_&]:max-w-none",
          // The open Duo lying flat: on the right page, clear of the hinge
          "[html[data-hinge]_&]:right-0 [html[data-hinge]_&]:left-[calc(var(--hinge-x)+var(--fold-clear))] [html[data-hinge]_&]:mx-0 [html[data-hinge]_&]:w-auto [html[data-hinge]_&]:max-w-none"
        )}
        data-beside-column={beside ? "" : undefined}
        // left 0 + right at the column: w-full would win over right
        style={
          beside
            ? { right: railWidth, width: "auto", maxWidth: "none" }
            : undefined
        }
        onPointerDownOutside={(e) => {
          const target = e.target as Element | null;
          if (target?.closest?.("[data-control-column]")) e.preventDefault();
        }}
      >
        <SheetDescription className="sr-only">
          Switch Claude&apos;s model between turns, or hand this session off to
          another agent
        </SheetDescription>
        {open ? (
          <SwitchBody
            session={session}
            onClose={close}
            onHandedOff={onHandedOff}
          />
        ) : (
          <SheetTitle className="sr-only">Agent and model</SheetTitle>
        )}
      </SheetContent>
    </Sheet>
  );
}

function CarryRow({
  ok,
  children,
}: {
  ok: boolean;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "flex min-h-[22px] items-center gap-2 text-[13px]",
        ok ? "text-foreground/90" : "text-muted-foreground"
      )}
    >
      {ok ? (
        <Check
          aria-hidden
          className="dark:text-work h-3.5 w-3.5 shrink-0 text-emerald-600"
          strokeWidth={2.6}
        />
      ) : (
        <X aria-hidden className="h-3.5 w-3.5 shrink-0" />
      )}
      {children}
    </span>
  );
}

/**
 * A family's versions as a segment, newest first: "5.5 · 5 · 4.8". The
 * first is the alias, which follows the family to each new release; the
 * rest hold the session on that exact version
 */
function VersionRow({
  label,
  ariaLabel,
  choices,
  value,
  disabled,
  dimmed,
  onPick,
}: {
  label: string;
  ariaLabel: string;
  choices: VersionChoice[];
  value: ClaudeModel | null;
  disabled: boolean;
  dimmed: boolean;
  onPick: (id: ClaudeModel) => void;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-2.5 transition-opacity",
        dimmed && "opacity-40"
      )}
      aria-disabled={dimmed || undefined}
    >
      <span className="text-muted-foreground w-[4.75rem] shrink-0 text-[13px] whitespace-nowrap">
        {label}
      </span>
      <div
        role="group"
        aria-label={ariaLabel}
        className="seg min-w-0 flex-1 justify-between rounded-3xl bg-[var(--sheet-fill)]"
      >
        {choices.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={value === c.id}
            aria-label={c.name}
            disabled={disabled}
            onClick={() => onPick(c.id)}
            className="h-11 min-w-0 flex-1 truncate rounded-[22px] px-1"
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Mounted while open, so the picks start from the session each time */
function SwitchBody({
  session,
  onClose,
  onHandedOff,
}: {
  session: Session;
  onClose: () => void;
  onHandedOff?: (newSession: Session) => void;
}) {
  const source = session.agent_type || "claude";
  const sourceName = agentName(source);
  const claude = source === "claude";
  const { status, transcriptModel } = useClaudeState(session.id, claude);
  const { preview, switchModel, handOff } = useHandoff(session, true);
  const { data: cli } = useCliStatus();
  // Labs' AI accounts, two or more: which one this Claude chat runs on
  const accountChoice = useAccountChoice();
  const accountShown = claude && !!accountChoice && !!sessionAccountOf(session);

  const current = claude
    ? currentModel(status?.model ?? transcriptModel, session.model)
    : { alias: null, label: null, model: null };
  const runningEffort = claude
    ? currentEffort(status?.effort?.level, session.effort)
    : null;

  const [agent, setAgent] = useState<string>(source);
  const [model, setModel] = useState<ClaudeModel | null>(current.model);
  const [effort, setEffort] = useState<EffortLevel | null>(runningEffort);
  const storedSubagents = currentSubagents(session.subagent_model);
  const [subagents, setSubagents] = useState<SubagentPick>(storedSubagents);
  // Whether agent types that name their own model keep it
  const storedOwnFirst = !!session.subagent_own_first;
  const [ownFirst, setOwnFirst] = useState(storedOwnFirst);
  const [sending, setSending] = useState(false);

  // The status line can land after the sheet opened: follow it until a pick
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (touched) return;
    setModel(current.model);
    setEffort(runningEffort);
  }, [touched, current.model, runningEffort]);

  const picks = modelPicks(current, model);
  const family = model ? claudeModelFamily(model) : null;
  const pickedName = agentName(agent);
  const modelOn = agent === "claude";
  // Effort is this Claude's own: a handoff starts with its default
  const effortOn = claude && agent === "claude";
  const modelChanged = !!model && model !== current.model;
  const effortChanged = !!effort && effort !== runningEffort;
  const subagentsChanged =
    claude &&
    (subagents !== storedSubagents ||
      (subagents !== "same" && ownFirst !== storedOwnFirst));
  const modelLabel = picks.find((p) => p.alias === family)?.label ?? null;
  const action = switchAction({
    source,
    sourceName,
    picked: agent,
    pickedName,
    modelLabel,
    modelChanged,
    effortChanged,
    subagentsChanged: agent === "claude" && subagentsChanged,
    busy: !!preview?.busy,
    paused: isPaused(session),
    settled: isSettled(session),
  });
  const caption = modelRowCaption({ source, picked: agent, pickedName });
  const disabled = sending || action.disabled;

  const confirmSwitch = (r: ModelSwitchResult) => {
    const what = modelChanged
      ? (modelLabel ?? r.model)
      : `${effortLabel(effort!)} effort`;
    if (!r.queued) toast(`${what} from the session's next start`);
    else toast(`Switching to ${what} between turns`);
  };

  /** Sub-agents: stored with the rest, then Claude restarts to read them */
  const applyWithRestart = async () => {
    const result = await switchModel({
      ...(modelChanged && model ? { model } : {}),
      ...(effortChanged && effort ? { effort } : {}),
      subagents,
      ownFirst,
    });
    const what = `sub-agents on ${subagentModelName(result.subagents ?? null)}${
      result.subagents && result.ownFirst ? " by default" : ""
    }`;
    if (!result.restart) {
      toast(`Saved: ${what} from the session's next start`);
      return;
    }
    const res = await fetchAsUser(`/api/sessions/${session.id}/restart`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ whenIdle: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(
        res.status === 409 && data?.busy
          ? `Saved: ${what} once ${sourceName} restarts. It's working now`
          : refusalText(data)
      );
      return;
    }
    window.dispatchEvent(
      new CustomEvent("agentos-session-restarted", {
        detail: { session: data.session },
      })
    );
    toast(`Restarting with ${what}`);
  };

  const run = async () => {
    if (disabled) return;
    setSending(true);
    try {
      if (action.kind === "handoff") {
        const result = await handOff({
          agentType: agent as HandoffAgent,
          model: agent === "claude" ? (model ?? undefined) : undefined,
        });
        haptic("success");
        toast(`Handed off to ${pickedName}`);
        onClose();
        onHandedOff?.(result.session);
      } else if (action.kind === "restart") {
        await applyWithRestart();
        haptic("success");
        onClose();
      } else if (action.kind === "model") {
        // Only what changed: an unchanged model sends no `/model`, which
        // would drop a variant like Opus (1M context) to the plain alias
        const result = await switchModel({
          ...(modelChanged && model ? { model } : {}),
          ...(effortChanged && effort ? { effort } : {}),
        });
        haptic("success");
        confirmSwitch(result);
        onClose();
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  const efforts = effortOptions(runningEffort, effort);
  const files = preview?.filesChanged ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pt-1 [html[data-fold=horizontal]_&]:gap-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <SheetTitle className="t-title text-[20px] leading-tight font-bold tracking-normal">
          Agent and model
        </SheetTitle>
        <span className="text-muted-foreground shrink-0 text-[13px]">
          Between turns
        </span>
      </div>

      {/* Model (Claude only) */}
      <div className="flex flex-col gap-2">
        <div className="text-muted-foreground flex items-center justify-between text-[13px]">
          <span className="text-foreground/90 font-semibold">Model</span>
          <span>Claude only</span>
        </div>
        <div
          role="radiogroup"
          aria-label="Claude model"
          aria-disabled={!modelOn || undefined}
          className={cn(
            "grid grid-cols-4 gap-2 transition-opacity",
            !modelOn && "opacity-40"
          )}
        >
          {picks.map((p) => (
            <button
              key={p.alias}
              type="button"
              role="radio"
              aria-checked={family === p.alias}
              disabled={!modelOn || sending}
              onClick={() => {
                setTouched(true);
                // The lit tile keeps its version; another starts at its newest
                if (family !== p.alias) setModel(familyPick(p.alias, current));
              }}
              className={cn(
                "pick min-w-0 gap-0.5 px-1 py-[9px]",
                family === p.alias && "on"
              )}
            >
              <span className="max-w-full truncate font-semibold">
                {p.label}
              </span>
              <span className="text-muted-foreground max-w-full truncate text-[11px] [html[data-fold=horizontal]_&]:hidden">
                {p.caption}
              </span>
            </button>
          ))}
        </div>
        {family && (
          <VersionRow
            label="Version"
            ariaLabel="Model version"
            choices={versionChoices(family)}
            value={model}
            disabled={!modelOn || sending}
            dimmed={!modelOn}
            onPick={(id) => {
              setTouched(true);
              setModel(id);
            }}
          />
        )}
        <div
          className={cn(
            "flex items-center gap-2.5 transition-opacity",
            !effortOn && "opacity-40"
          )}
          aria-disabled={!effortOn || undefined}
        >
          <span className="text-muted-foreground w-[4.75rem] shrink-0 text-[13px] whitespace-nowrap">
            Effort
          </span>
          <div
            role="group"
            aria-label="Effort"
            className="seg min-w-0 flex-1 justify-between rounded-3xl bg-[var(--sheet-fill)]"
          >
            {efforts.map((level) => (
              <button
                key={level}
                type="button"
                aria-pressed={effort === level}
                disabled={!effortOn || sending}
                onClick={() => {
                  setTouched(true);
                  setEffort(level);
                }}
                className="h-11 min-w-0 flex-1 truncate rounded-[22px] px-1"
              >
                {effortLabel(level)}
              </button>
            ))}
          </div>
        </div>
        <div
          className={cn(
            "flex items-center gap-2.5 transition-opacity",
            !effortOn && "opacity-40"
          )}
          aria-disabled={!effortOn || undefined}
        >
          <span className="text-muted-foreground w-[4.75rem] shrink-0 text-[13px] whitespace-nowrap">
            Sub-agents
          </span>
          <div
            role="group"
            aria-label="Sub-agents' model"
            className="seg min-w-0 flex-1 justify-between rounded-3xl bg-[var(--sheet-fill)]"
          >
            {SUBAGENT_PICKS.map((pick) => (
              <button
                key={pick}
                type="button"
                aria-pressed={subagentSegment(subagents) === pick}
                aria-label={
                  pick === "same"
                    ? "Same as the session"
                    : subagentModelName(
                        subagentSegment(subagents) === pick ? subagents : pick
                      )
                }
                disabled={!effortOn || sending}
                onClick={() => {
                  setTouched(true);
                  // The lit family keeps its version
                  if (subagentSegment(subagents) !== pick) setSubagents(pick);
                }}
                className="h-11 min-w-0 flex-1 truncate rounded-[22px] px-1"
              >
                {subagentPickLabel(pick)}
              </button>
            ))}
          </div>
        </div>
        {subagents !== "same" && (
          <VersionRow
            label=""
            ariaLabel="Sub-agents' model version"
            choices={versionChoices(claudeModelFamily(subagents))}
            value={subagents}
            disabled={!effortOn || sending}
            dimmed={!effortOn}
            onPick={(id) => {
              setTouched(true);
              setSubagents(id);
            }}
          />
        )}
        {subagents !== "same" && (
          <div
            className={cn(
              "flex items-center gap-2.5 transition-opacity",
              !effortOn && "opacity-40"
            )}
            aria-disabled={!effortOn || undefined}
          >
            <span className="text-muted-foreground w-[4.75rem] shrink-0 text-[13px] whitespace-nowrap">
              Applies to
            </span>
            <div
              role="group"
              aria-label="Which agents the sub-agents' model applies to"
              className="seg min-w-0 flex-1 justify-between rounded-3xl bg-[var(--sheet-fill)]"
            >
              {[false, true].map((own) => (
                <button
                  key={String(own)}
                  type="button"
                  aria-pressed={ownFirst === own}
                  aria-label={
                    own
                      ? "Agent's own first: an agent type that names its own model keeps it"
                      : "Every agent, even one that names its own model"
                  }
                  disabled={!effortOn || sending}
                  onClick={() => {
                    setTouched(true);
                    setOwnFirst(own);
                  }}
                  className="h-11 min-w-0 flex-1 truncate rounded-[22px] px-1"
                >
                  {subagentScopeName(own)}
                </button>
              ))}
            </div>
          </div>
        )}
        {caption && (
          <p
            className={cn(
              "text-muted-foreground text-[13px]",
              // Half folded the dimmed row says enough without it
              !modelOn && "[html[data-fold=horizontal]_&]:hidden"
            )}
          >
            {caption}
          </p>
        )}
      </div>

      {accountShown && (
        <>
          <div className="h-px shrink-0 bg-[var(--hair)]" />
          <AccountSwitch session={session} onDone={onClose} />
        </>
      )}

      <div className="h-px shrink-0 bg-[var(--hair)]" />

      {/* Agent: another one is a handoff */}
      <div className="flex flex-col gap-2">
        <div className="text-muted-foreground flex items-center justify-between text-[13px]">
          <span className="text-foreground/90 font-semibold">Agent</span>
          <span>Switching is a handoff</span>
        </div>
        <div
          role="radiogroup"
          aria-label="Agent"
          className="grid grid-cols-3 gap-2"
        >
          {HANDOFF_AGENTS.map((type) => {
            const missing = type !== source && cli?.[type]?.installed === false;
            return (
              <button
                key={type}
                type="button"
                role="radio"
                aria-checked={agent === type}
                aria-label={
                  missing
                    ? `${agentName(type)}, not installed`
                    : agentName(type)
                }
                disabled={missing || sending}
                onClick={() => {
                  setTouched(true);
                  setAgent(type);
                }}
                className={cn(
                  "pick min-h-12 min-w-0 flex-row gap-2 px-1 py-2 disabled:opacity-40",
                  agent === type && "on"
                )}
              >
                <Avatar {...agentAvatar(type)} size="sm" />
                <span className="min-w-0 truncate">{agentName(type)}</span>
              </button>
            );
          })}
        </div>

        {agent !== source && (
          <div className="flex flex-col gap-2.5 rounded-2xl bg-[var(--sheet-fill)] px-3.5 py-3">
            {/* Half folded the button and "Switching is a handoff" say
                it, and the details must fit above the button */}
            <p className="text-foreground/90 text-sm [html[data-fold=horizontal]_&]:hidden">
              {pickedName} starts a new session in the same folder with a
              summary of this one.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-muted-foreground text-[13px] font-semibold">
                  Carries over
                </span>
                <CarryRow ok>Summary</CarryRow>
                {files > 0 && (
                  <CarryRow ok>
                    {files} {files === 1 ? "file" : "files"} changed
                  </CarryRow>
                )}
                {preview?.plan && preview.plan.total > 0 && (
                  <CarryRow ok>
                    Open plan, {preview.plan.done} of {preview.plan.total}
                  </CarryRow>
                )}
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-muted-foreground text-[13px] font-semibold">
                  Stays here
                </span>
                <CarryRow ok={false}>Full transcript</CarryRow>
                <span className="text-muted-foreground mt-0.5 text-[13px]">
                  {sourceName}&apos;s session stays in the list, paused.
                </span>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="sticky bottom-0 mt-auto flex flex-col gap-1.5 bg-[var(--sheet)] pt-1">
        {action.note && (
          <p
            role="status"
            className="text-muted-foreground text-center text-[13px]"
          >
            {action.note}
          </p>
        )}
        <button
          type="button"
          onClick={run}
          disabled={disabled}
          className="pill pill-primary h-[50px] w-full rounded-[25px] text-base active:opacity-80 disabled:opacity-50"
        >
          {sending ? (
            <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
          ) : (
            action.kind === "handoff" && (
              <Avatar
                {...agentAvatar(agent)}
                size="sm"
                className="h-[22px] w-[22px] rounded-md text-[11px]"
              />
            )
          )}
          <span className="truncate">{action.label}</span>
        </button>
      </div>
    </div>
  );
}
