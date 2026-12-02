"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { confirmAction } from "@/components/ui/confirm";
import type { PageProps } from "@/components/WorkspacePage/pages";
import { useTabMachineId } from "@/data/machines";
import { runCommandAgain } from "@/data/commands";
import { runKeys, useRunAction, useRuns } from "@/data/runs";
import { useViewport } from "@/hooks/useViewport";
import { switchMachine } from "@/lib/client/machine";
import { HUB_TARGET } from "@/lib/machine-marker";
import {
  SOURCE_WORD,
  durationText,
  fullWhenText,
  isLive,
  runDuration,
  runStateWord,
} from "@/lib/runs/format";
import { inTerminal } from "@/lib/runs/sources/scripts";
import type { RunAction, RunOpen, RunView } from "@/lib/runs/types";
import { cn } from "@/lib/utils";
import { backPage, openPage } from "@/stores/workspacePage";
import { CommandFactsList, CommandSummary } from "./CommandFacts";
import { RunLog } from "./RunLog";
import { RunMark, RunStateChip } from "./RunMark";
import { NoteButton, useRunClock } from "./RunList";
import { durationCell, machineIcon } from "./RunRow";
import { pagePad, useRunsLayout } from "./layout";

const OPEN_LABEL: Record<RunOpen["kind"], string> = {
  session: "Open the chat",
  project: "Open the project",
  agent: "Open the agent",
};

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}

/** "Job: Deploy to live"; just the title when it already says what it is */
function whatText(run: RunView): string {
  const kind = SOURCE_WORD[run.source];
  return run.title.toLowerCase().includes(kind.toLowerCase())
    ? run.title
    : `${kind}: ${run.title}`;
}

/** A script's line is its command, and " · exit N" when it failed */
function scriptParts(detail: string): { command: string; exit: string | null } {
  const m = /^([\s\S]*) · exit (\d+)$/.exec(detail);
  return m ? { command: m[1], exit: m[2] } : { command: detail, exit: null };
}

/** A few plain lines about what happens next, by kind and state */
function noteFor(run: RunView): string | null {
  if (inTerminal(run)) return "Running in a terminal. Stop it there.";
  if (run.source === "job" && run.state === "waiting")
    return "Answer it in the chat.";
  if (run.source === "script" && !isLive(run.state))
    return "Run it again from the project's scripts.";
  if (run.source === "workflow" && isLive(run.state))
    return "Stop it from its chat.";
  return null;
}

/** One run, read-only: what, its state, who started it, where, when, how long */
export function RunDetail({
  runId,
  view,
  onOpenSession,
}: {
  runId: string;
  view: PageProps<"runs">["view"];
  onOpenSession: PageProps<"runs">["onOpenSession"];
}) {
  const layout = useRunsLayout();
  const { bar, column, mode } = layout;
  const { data, isPending, error, refetch } = useRuns({ limit: 200 });
  const run = data?.runs.find((r) => r.id === runId) ?? null;
  const now = useRunClock(!!run && isLive(run.state));
  const act = useRunAction();
  const tab = useTabMachineId();
  const [busy, setBusy] = useState<"cancel" | "again" | null>(null);
  const client = useQueryClient();
  const { isTouch } = useViewport();

  /** A command once more: asked first, then its own new page */
  const commandAgain = async (current: RunView) => {
    const whose =
      current.command?.codeFrom?.kind === "project"
        ? "the project's code"
        : "the chat's code";
    const ok = await confirmAction({
      title: "Run it again?",
      message: `Run this command again on ${current.machine.name} with ${whose} as it is now?`,
      confirmLabel: "Run again",
      cancelLabel: "Not now",
    });
    if (!ok) return;
    setBusy("again");
    try {
      const next = await runCommandAgain(current.sourceId);
      await client.refetchQueries({ queryKey: runKeys.all });
      toast.success(`Started on ${current.machine.name}`);
      openPage({ kind: "runs", runId: `command:${next.id}` });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "It didn't start.");
    } finally {
      setBusy(null);
    }
  };

  const doAction = async (kind: "cancel" | "again", action: RunAction) => {
    if (kind === "again" && run?.command) return commandAgain(run);
    if (kind === "cancel") {
      const ok = await confirmAction({
        title: run?.command ? "Cancel this command?" : "Cancel this run?",
        message: run?.command
          ? "It stops now, with everything in its process group. Anything it started apart from that, such as a daemon or a simulator, keeps running. Its output so far is kept."
          : run?.actions.again
            ? "It stops now. You can run it again later."
            : "It stops now.",
        confirmLabel: "Cancel run",
        cancelLabel: "Keep it",
        destructive: true,
      });
      if (!ok) return;
    }
    setBusy(kind);
    const why = await act(action);
    setBusy(null);
    if (why) toast.error(why);
    else if (kind === "again") toast.success("Started again");
  };

  const open = (target: RunOpen) => {
    if (target.kind === "project")
      return openPage({ kind: "project", projectId: target.projectId });
    if (target.kind === "agent")
      return openPage({ kind: "agent", agentId: target.agentId });
    const onHub = !tab || tab === HUB_TARGET;
    if (!onHub) return switchMachine(null, { session: target.sessionId });
    const session = view.sessions.find((s) => s.id === target.sessionId);
    if (session) onOpenSession(session);
    else toast.error("That chat is no longer here.");
  };

  const back = !column;
  const backButton = back && (
    <button
      type="button"
      onClick={backPage}
      aria-label="Back to runs"
      className={cn(
        "text-muted-foreground hover:bg-accent active:bg-accent grid flex-none place-items-center rounded-full",
        bar ? "h-[30px] w-[30px] rounded-[8px]" : "-ml-2 h-[44px] w-[44px]"
      )}
    >
      <ChevronLeft className="h-5 w-5" />
    </button>
  );

  if (!run) {
    const gone = !!data && !isPending;
    return (
      <div
        data-runs-page
        className={cn("flex min-h-0 flex-1 flex-col", !bar && pagePad(mode))}
      >
        {bar ? (
          <header className="border-border flex h-[var(--nx-topbar)] flex-none items-center gap-2.5 border-b px-3.5">
            {backButton}
            <h1 className="text-[0.875rem] font-semibold">Runs</h1>
          </header>
        ) : (
          backButton
        )}
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
          <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] text-[15px]">
            {gone
              ? "This run is no longer listed."
              : error
                ? "Could not load this run."
                : "Loading…"}
          </p>
          {gone ? (
            <NoteButton onClick={backPage}>Back to runs</NoteButton>
          ) : (
            error && (
              <NoteButton onClick={() => void refetch()}>Try again</NoteButton>
            )
          )}
        </div>
      </div>
    );
  }

  const Machine = machineIcon(run.machine.id);
  const took = runDuration(run, now);
  const note = noteFor(run);
  const { cancel, again } = run.actions;
  const openTo = run.actions.open;
  const script =
    run.source === "script" && run.detail ? scriptParts(run.detail) : null;

  const buttons = (
    <>
      {cancel && (
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void doAction("cancel", cancel)}
          className={cn(
            "pill text-nx-bad border-border border bg-transparent disabled:opacity-50",
            bar
              ? "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
              : "h-[44px] px-4 text-[15px]"
          )}
        >
          {busy === "cancel" ? "Cancelling…" : "Cancel run"}
        </button>
      )}
      {again && (
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void doAction("again", again)}
          className={cn(
            "pill pill-secondary disabled:opacity-50",
            bar
              ? "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
              : "h-[44px] px-4 text-[15px]"
          )}
        >
          {busy === "again" ? "Starting…" : "Run again"}
        </button>
      )}
      {openTo && (
        <button
          type="button"
          onClick={() => open(openTo)}
          className={cn(
            "pill pill-primary",
            bar
              ? "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
              : "h-[44px] px-4 text-[15px]"
          )}
        >
          {OPEN_LABEL[openTo.kind]}
        </button>
      )}
    </>
  );

  const fields = (
    <dl className="nx-desk:gap-y-2 nx-desk:text-[length:var(--nx-fs)] grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-[15px]">
      <Field label="What">{whatText(run)}</Field>
      <Field label="Started by">
        {run.startedBy ? (
          run.actions.open?.kind === "session" ? (
            <button
              type="button"
              onClick={() => open(run.actions.open!)}
              className={cn(
                "text-nx-ac2 inline-flex max-w-full items-center gap-0.5 text-left font-medium hover:underline",
                // A target of its own on touch
                !bar && "-my-[7px] min-h-[38px]"
              )}
            >
              <span className="truncate">{run.startedBy.name}</span>
              <ChevronRight aria-hidden className="h-3.5 w-3.5 flex-none" />
            </button>
          ) : (
            run.startedBy.name
          )
        ) : (
          <span className="text-muted-foreground">Not from a chat</span>
        )}
      </Field>
      <Field label="Where">
        <span className="inline-flex max-w-full items-center gap-1.5">
          <Machine
            aria-hidden
            className="text-muted-foreground h-3.5 w-3.5 flex-none"
          />
          <span className="truncate">
            {run.machine.name}
            {run.project ? ` · ${run.project.name}` : ""}
          </span>
        </span>
      </Field>
      <Field label="When">{fullWhenText(run.startedAt, now)}</Field>
      <Field label="How long">
        {took === null
          ? isLive(run.state)
            ? durationCell(run, now)
            : "Not known"
          : `${durationText(took)}${isLive(run.state) ? " so far" : ""}`}
      </Field>
    </dl>
  );

  const facts = run.command;
  const content = facts ? (
    <div className="nx-desk:gap-4 flex flex-col gap-5">
      <CommandSummary run={run} facts={facts} now={now} />
      <CommandFactsList
        run={run}
        facts={facts}
        now={now}
        bar={bar}
        onOpenChat={
          run.actions.open?.kind === "session"
            ? () => open(run.actions.open!)
            : null
        }
      />
    </div>
  ) : (
    <div className="nx-desk:gap-4 flex flex-col gap-5">
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <RunStateChip state={run.state} />
        </div>
        {run.detail && run.source !== "script" && (
          <p
            className={cn(
              "nx-desk:text-[length:var(--nx-fs)] text-[15px] [overflow-wrap:anywhere]",
              run.state === "failed" ? "text-nx-bad" : "text-foreground/90"
            )}
          >
            {run.detail}
          </p>
        )}
        {note && (
          <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] text-[14px]">
            {note}
          </p>
        )}
      </div>
      {fields}
      {script && (
        <div className="flex flex-col gap-1.5">
          <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] font-semibold">
            Command
          </span>
          {/* Code stays in code letters */}
          <pre className="bg-nx-b1 border-border nx-desk:text-[length:var(--nx-fs-sm)] overflow-x-auto rounded-[10px] border px-3 py-2 font-mono text-[13px] [overflow-wrap:anywhere] whitespace-pre-wrap">
            {script.command}
          </pre>
          {script.exit && (
            <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] text-[14px]">
              It ended with code {script.exit}.
            </span>
          )}
        </div>
      )}
    </div>
  );

  // A command's output, opened by the person (one tap; open while it runs)
  const log = facts && (
    <RunLog
      id={run.sourceId}
      // Output can come only once it is set up or runs, and its machine is there
      live={
        (facts.state === "running" || facts.state === "sending") &&
        !facts.offline
      }
      size={facts.log.size}
      dropped={facts.log.dropped}
      held={facts.log.held}
      gone={facts.log.gone}
      touch={!bar && isTouch}
      short={mode === "duo-closed"}
    />
  );

  if (bar)
    return (
      <div data-runs-page className="flex min-h-0 flex-1 flex-col">
        <header className="border-border flex h-[var(--nx-topbar)] flex-none items-center gap-2.5 overflow-hidden border-b px-3.5">
          {backButton}
          <button
            type="button"
            onClick={backPage}
            className="text-muted-foreground flex-none text-[length:var(--nx-fs)] hover:underline"
          >
            Runs
          </button>
          <ChevronRight
            aria-hidden
            className="text-muted-foreground h-3.5 w-3.5 flex-none"
          />
          <h1 className="min-w-0 truncate text-[0.875rem] font-semibold">
            {run.title}
          </h1>
          <RunMark state={run.state} className="flex-none" />
          <span className="min-w-0 flex-1" />
          <div className="flex flex-none items-center gap-2">{buttons}</div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-8">
          <div className="max-w-[640px]">{content}</div>
          {log && <div className="mt-5 max-w-[880px]">{log}</div>}
        </div>
      </div>
    );

  const meta = [
    run.machine.name,
    durationCell(run, now),
    run.startedBy ? `from ${run.startedBy.name}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div data-runs-page className="flex min-h-0 flex-1 flex-col">
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-5 overflow-x-hidden overflow-y-auto overscroll-contain pb-6",
          pagePad(mode)
        )}
      >
        <header className="flex min-w-0 flex-none items-start gap-1">
          {backButton}
          <div className="flex min-w-0 flex-1 flex-col pt-1.5">
            <h1 className="truncate text-[20px] leading-tight font-semibold">
              {run.title}
            </h1>
            <p className="text-muted-foreground truncate text-[13px]">{meta}</p>
          </div>
        </header>
        <div className={cn(mode === "desktop" && "max-w-[640px]")}>
          {content}
        </div>
        {log && (
          <div className={cn("min-w-0", mode === "desktop" && "max-w-[880px]")}>
            {log}
          </div>
        )}
      </div>
      {(cancel || again || openTo) && (
        <div
          className={cn(
            "border-border flex flex-none flex-col-reverse gap-2 border-t pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] min-[440px]:flex-row min-[440px]:justify-end [&>button]:w-full min-[440px]:[&>button]:w-auto",
            mode === "duo-closed" ? "pr-2 pl-5" : "px-5"
          )}
        >
          {buttons}
        </div>
      )}
    </div>
  );
}
