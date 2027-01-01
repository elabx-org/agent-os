"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { confirmAction } from "@/components/ui/confirm";
import type { PageProps } from "@/components/WorkspacePage/pages";
import { useTabMachineId } from "@/data/machines";
import { runCommandAgain } from "@/data/commands";
import {
  PipelineError,
  runPipelineAgain,
  runPipelineAgainFrom,
  stopPipeline,
} from "@/data/pipelines";
import { RunPageError, runKeys, useRunAction, useRunPage } from "@/data/runs";
import { lastSeenWhere } from "@/lib/runs/machine-workflows";
import { useViewport } from "@/hooks/useViewport";
import { switchMachine } from "@/lib/client/machine";
import { HUB_TARGET } from "@/lib/machine-marker";
import {
  SOURCE_WORD,
  durationText,
  fullWhenText,
  isLive,
  runDuration,
} from "@/lib/runs/format";
import type { RunPageData } from "@/lib/runs/page";
import { inTerminal } from "@/lib/runs/sources/scripts";
import { findStep, flatSteps } from "@/lib/runs/steps";
import { usualText } from "@/lib/runs/history";
import { footActions } from "@/lib/runs/screen";
import { pipelineStepData } from "@/lib/runs/pipeline-steps";
import { copyLine, ownerApproved } from "@/lib/pipelines/screen";
import { summarizeStep } from "@/lib/runs/summary";
import type { RunAction, RunOpen, RunView } from "@/lib/runs/types";
import { cn } from "@/lib/utils";
import { openSubagent } from "@/stores/agentOpen";
import { backPage, openPage } from "@/stores/workspacePage";
import { CommandFactsList } from "./CommandFacts";
import { EarlierRuns } from "./EarlierRuns";
import { PipelineCancelDialog, PipelineConfirmDialog } from "./PipelineConfirm";
import { PipelinesSheet, type PipelinesAt } from "./PipelinesSheet";
import { NoteButton, useRunClock } from "./RunList";
import {
  BackButton,
  FactsLine,
  HeaderButtons,
  WhereChip,
  type HeaderButton,
} from "./RunHeader";
import { CompareDetail } from "./CompareDetail";
import { ResearchDetail } from "./ResearchDetail";
import { durationCell, machineIcon } from "./RunRow";
import { sendFailure } from "./SendFailureButton";
import { StepGraph, useStickyPick } from "./StepGraph";
import { StepPanel } from "./StepPanel";
import { PipelineStepExtra } from "./PipelineStepExtra";
import { WatchSimButton } from "./WatchSimButton";
import { pagePad, useRunsLayout } from "./layout";
import {
  useSpreadFold,
  useSpreadPages,
} from "@/components/views/SessionSpread";

const OPEN_LABEL: Record<RunOpen["kind"], string> = {
  session: "Open the chat",
  project: "Open the project",
  agent: "Open the agent",
  work: "Open its Work",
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

/** A plain line about what happens next, by kind and state */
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

/** A workflow's agents in one sentence */
function agentsLine(data: RunPageData): string | null {
  if (data.run.source !== "workflow") return null;
  const steps = flatSteps(data.graph);
  if (steps.length === 0) return null;
  return summarizeStep({
    kind: "workflow",
    passed: steps.filter((s) => s.state === "passed").length,
    failed: steps.filter((s) => s.state === "failed").length,
    total: steps.length,
  }).sentences[0];
}

/** About this run: what ran, where, when; a command's full facts */
function AboutRun({
  run,
  now,
  bar,
  onOpenChat,
  onOpenPipeline = null,
}: {
  run: RunView;
  now: number;
  bar: boolean;
  onOpenChat: (() => void) | null;
  /** A pipeline run: its pipeline in the Pipelines sheet */
  onOpenPipeline?: (() => void) | null;
}) {
  const facts = run.command;
  const Machine = machineIcon(run.machine.id);
  const took = runDuration(run, now);
  const script =
    run.source === "script" && run.detail ? scriptParts(run.detail) : null;
  const note = noteFor(run);
  return (
    <section
      aria-label="About this run"
      className="flex min-w-0 flex-col gap-2"
    >
      <h3 className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] px-1 text-[13px] font-semibold">
        About this run
      </h3>
      {note && (
        <p className="nx-desk:text-[length:var(--nx-fs)] px-1 text-[14px]">
          {note}
        </p>
      )}
      {facts ? (
        <CommandFactsList
          run={run}
          facts={facts}
          now={now}
          bar={bar}
          onOpenChat={onOpenChat}
        />
      ) : (
        <dl className="nx-desk:gap-y-2 nx-desk:text-[length:var(--nx-fs)] grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 px-1 text-[15px]">
          <Field label="What">{whatText(run)}</Field>
          {run.source === "job" && run.detail && (
            <Field label="Now">{run.detail}</Field>
          )}
          <Field label="Started by">
            {run.trigger ? (
              run.trigger.text
            ) : run.startedBy ? (
              onOpenChat ? (
                <button
                  type="button"
                  onClick={onOpenChat}
                  className={cn(
                    "text-nx-ac2 inline-flex max-w-full items-center gap-0.5 text-left font-medium hover:underline",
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
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {run.machine.name}
                {run.project && !run.pipeline?.home
                  ? ` · ${run.project.name}`
                  : ""}
              </span>
            </span>
          </Field>
          {run.pipeline?.home && run.project && (
            <Field label="Project">
              {`${run.project.name} on ${run.pipeline.home.machineName}`}
            </Field>
          )}
          {run.pipeline && (
            <Field label="Version">{run.pipeline.version}</Field>
          )}
          {run.pipeline && (
            <Field label="Code">{`${run.pipeline.codeFrom.name}'s code`}</Field>
          )}
          <Field label="When">{fullWhenText(run.startedAt, now)}</Field>
          <Field label="How long">
            {took === null
              ? isLive(run.state)
                ? durationCell(run, now)
                : "Not known"
              : `${durationText(took)}${isLive(run.state) ? " so far" : ""}`}
          </Field>
          {script && (
            <Field label="Command">
              {/* Code stays in code letters */}
              <pre className="bg-nx-b1 border-border nx-desk:text-[length:var(--nx-fs-sm)] max-h-[30vh] overflow-x-hidden overflow-y-auto rounded-[10px] border px-3 py-2 font-mono text-[13px] [overflow-wrap:anywhere] whitespace-pre-wrap">
                {script.command}
              </pre>
            </Field>
          )}
        </dl>
      )}
      {run.source === "command" && (
        <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] px-1 text-[12px]">
          Kept files stay on the machine that made them. This server keeps the
          log.
        </p>
      )}
      {run.pipeline && onOpenPipeline && (
        <button
          type="button"
          onClick={onOpenPipeline}
          className={cn(
            "text-nx-ac2 inline-flex items-center gap-0.5 self-start px-1 font-medium hover:underline",
            bar
              ? "min-h-[26px] text-[length:var(--nx-fs-sm)]"
              : "min-h-[38px] text-[14px]"
          )}
        >
          Open the pipeline
          <ChevronRight aria-hidden className="h-3.5 w-3.5 flex-none" />
        </button>
      )}
    </section>
  );
}

/** A run shown as last read: its spinners stop, as nothing is known to go on */
const STILL = "[&_*]:animate-none!";

/**
 * One run, every kind: where it stands in words, its steps as a graph
 * (columns left to right on wide screens, a list on narrow ones), the
 * picked step's plain summary, log, kept files or changes, earlier runs
 * of the same thing, and its actions
 */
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
  const { data, error, refetch, dataUpdatedAt } = useRunPage(runId);
  // A linked machine's workflow that can't be read now: what is shown is
  // as last read, and the page says why it isn't up to date
  const stale =
    data && error instanceof RunPageError && error.plain
      ? (error.stale ?? error.message)
      : null;
  const shown = data?.run ?? null;
  // ...and it stops claiming to go on: no running clock, "Last seen running"
  const run =
    shown && stale
      ? { ...shown, where: lastSeenWhere(shown.where, isLive(shown.state)) }
      : shown;
  const clock = useRunClock(!!run && isLive(run.state) && !stale);
  const now = stale ? Math.min(clock, dataUpdatedAt || clock) : clock;
  const act = useRunAction();
  const tab = useTabMachineId();
  const [busy, setBusy] = useState<"cancel" | "again" | null>(null);
  const client = useQueryClient();
  const { isTouch } = useViewport();
  const [picked, setPicked] = useStickyPick(data?.graph ?? null, null);
  const root = useRef<HTMLDivElement>(null);
  // A pipeline run: "Run again" asks first; "Open the pipeline" opens its sheet
  const [pipelineAgain, setPipelineAgain] = useState(false);
  // "Run again from <step>": asks first; a refusal that the copy is gone hides it
  const [pipelineFrom, setPipelineFrom] = useState<{
    index: number;
    name: string;
  } | null>(null);
  const [fromRefused, setFromRefused] = useState<string | null>(null);
  const [pipelineCancel, setPipelineCancel] = useState(false);
  const [pipelineAt, setPipelineAt] = useState<PipelinesAt | null>(null);

  const touch = !bar && (isTouch || mode !== "desktop");
  const rowGraph = mode === "desktop" || mode === "duo-open" || mode === "book";
  const withAside = mode === "desktop";

  // Escape goes back, as Back does, unless a dialog or a text field has it
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable=true]")) return;
    if (document.querySelector("[role=dialog], [role=alertdialog]")) return;
    e.preventDefault();
    backPage();
  };
  // On the desktop the page takes the keyboard when it opens
  useEffect(() => {
    if (bar) root.current?.focus({ preventScroll: true });
  }, [bar]);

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

  /** A pipeline, once asked: the step in flight stops, the rest don't run */
  const pipelineStop = async (current: RunView) => {
    setBusy("cancel");
    try {
      await stopPipeline(current.sourceId);
      await client.refetchQueries({ queryKey: runKeys.all });
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "It wasn't cancelled."
      );
    } finally {
      setBusy(null);
    }
  };

  const doAction = async (kind: "cancel" | "again", action: RunAction) => {
    if (run?.source === "pipeline") {
      if (kind === "again") return setPipelineAgain(true);
      return setPipelineCancel(true);
    }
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
    void refetch();
  };

  const onHub = !tab || tab === HUB_TARGET;
  const open = (target: RunOpen) => {
    if (target.kind === "project")
      return openPage({ kind: "project", projectId: target.projectId });
    if (target.kind === "agent")
      return openPage({ kind: "agent", agentId: target.agentId });
    // A coordinator's plan: its Work panel, as a page (the plan is the hub's)
    if (target.kind === "work") {
      if (!onHub) return switchMachine(null, { session: target.sessionId });
      return openPage({ kind: "work", sessionId: target.sessionId });
    }
    // A chat on a linked machine: the tab goes there, onto that chat
    if (target.machineId)
      return switchMachine(target.machineId, { session: target.sessionId });
    if (!onHub) return switchMachine(null, { session: target.sessionId });
    const session = view.sessions.find((s) => s.id === target.sessionId);
    if (session) onOpenSession(session);
    else toast.error("That chat is no longer here.");
  };

  if (!data || !run) {
    const gone = error instanceof RunPageError && error.status === 404;
    // A linked machine's workflow says plainly why it can't be read
    const plain =
      error instanceof RunPageError && error.plain && !gone
        ? error.message
        : null;
    return (
      <div
        data-runs-page
        className={cn("flex min-h-0 flex-1 flex-col", !bar && pagePad(mode))}
      >
        {bar ? (
          <header className="border-border flex h-[var(--nx-topbar)] flex-none items-center gap-2.5 border-b px-3.5">
            {!column && <BackButton bar />}
            <h1 className="text-[0.875rem] font-semibold">Runs</h1>
          </header>
        ) : (
          !column && <BackButton bar={false} />
        )}
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
          {!gone && !error && (
            <div aria-hidden className="flex w-[240px] flex-col gap-2">
              <div className="bg-foreground/[0.07] h-4 w-3/4 rounded" />
              <div className="bg-foreground/[0.05] h-3 w-1/2 rounded" />
            </div>
          )}
          <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] text-[15px]">
            {gone
              ? "This run is no longer listed."
              : plain
                ? plain
                : error
                  ? "Could not load this run."
                  : "Loading"}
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

  // A research run (Labs' Research): its question and report, not steps
  if (run.source === "research") {
    const to = run.actions.open;
    return (
      <ResearchDetail
        data={data}
        run={run}
        now={now}
        onOpenChat={to ? () => open(to) : null}
        onRefetch={() => void refetch()}
      />
    );
  }

  // A comparison (Labs' Compare models): its prompt and answers
  if (run.source === "compare")
    return (
      <CompareDetail
        data={data}
        run={run}
        now={now}
        onOpenSession={(sessionId) =>
          open({ kind: "session", sessionId, machineId: null })
        }
        onRefetch={() => void refetch()}
      />
    );

  const graph = data.graph;
  const step = findStep(graph, picked);
  // A pipeline's started step is drawn from its own command run's page
  const isPipeline = run.source === "pipeline";
  const stepData = isPipeline ? pipelineStepData(data, step?.id ?? null) : null;
  const live = isLive(run.state);
  const { cancel, again } = run.actions;
  const openTo = run.actions.open;
  const openChat = openTo?.kind === "session" ? () => open(openTo) : null;
  const failure = sendFailure({
    data,
    sessions: view.sessions,
    tab,
    openChat: onOpenSession,
  });
  const openAgent =
    run.source === "workflow" && openTo?.kind === "session"
      ? (agentId: string) => {
          if (openTo.machineId)
            return switchMachine(openTo.machineId, {
              session: openTo.sessionId,
            });
          if (!onHub) return switchMachine(null, { session: openTo.sessionId });
          const session = view.sessions.find((s) => s.id === openTo.sessionId);
          if (!session) return toast.error("That chat is no longer here.");
          onOpenSession(session);
          openSubagent(session.id, agentId);
        }
      : null;
  const jobChat = data.jobChat
    ? () =>
        switchMachine(data.jobChat!.machineId, {
          session: data.jobChat!.sessionId,
        })
    : null;

  const buttons: HeaderButton[] = [];
  if (cancel && live)
    buttons.push({
      id: "cancel",
      label: "Cancel run",
      busyLabel: "Cancelling…",
      busy: busy === "cancel",
      disabled: busy !== null,
      tone: "danger",
      onClick: () => void doAction("cancel", cancel),
    });
  if (again && (!isPipeline || data.pipeline))
    buttons.push({
      id: "again",
      label: "Run again",
      busyLabel: "Starting…",
      busy: busy === "again",
      disabled: busy !== null,
      tone: "secondary",
      onClick: () => void doAction("again", again),
    });
  if (failure?.kind === "send")
    buttons.push({
      id: "send",
      label: "Send the failure to the chat",
      tone: "primary",
      onClick: failure.send,
    });
  if (openTo)
    buttons.push({
      id: "open",
      label: OPEN_LABEL[openTo.kind],
      // "Run again from <step>" is the page's main action when it is offered
      tone:
        failure?.kind === "send" || run.pipeline?.againFrom
          ? "secondary"
          : "primary",
      onClick: () => open(openTo),
    });

  // A pipeline run's second-slice parts: its copy of the code, a step kept
  // from an earlier run, and the going step's progress
  const pf = run.pipeline ?? null;
  const machineWord =
    run.machine.id === "hub" ? "this server" : run.machine.name;
  const againFrom =
    pf?.againFrom && fromRefused !== run.id && data.pipeline
      ? pf.againFrom
      : null;
  const copyText = pf
    ? fromRefused === run.id && pf.againFrom
      ? copyLine(
          { space: pf.space, againFrom: null, copyGone: true },
          run.state,
          machineWord,
          now
        )
      : copyLine(pf, run.state, machineWord, now)
    : null;
  const stepIndex =
    step && /^s\d+$/.test(step.id) ? Number(step.id.slice(1)) : -1;
  const stepFacts = pf && stepIndex >= 0 ? (pf.steps[stepIndex] ?? null) : null;
  const carried =
    stepFacts?.carriedFrom != null && pf?.againOf
      ? { number: stepFacts.carriedFrom, runId: `pipeline:${pf.againOf}` }
      : null;
  const copyNote =
    copyText || againFrom ? (
      <div
        data-pipeline-copy=""
        className="bg-nx-b1 border-border flex min-w-0 flex-col items-start gap-2 rounded-[10px] border px-3 py-2.5"
      >
        {copyText && (
          <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[14px] [overflow-wrap:anywhere]">
            {copyText}
          </p>
        )}
        {againFrom && (
          <button
            type="button"
            onClick={() => setPipelineFrom(againFrom)}
            disabled={busy !== null}
            className={cn(
              "pill focus-visible:ring-ring max-w-full focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
              failure?.kind === "send" ? "pill-secondary" : "pill-primary",
              touch
                ? "h-[44px] px-4 text-[15px]"
                : "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
            )}
          >
            <span className="truncate">{`Run again from ${againFrom.name}`}</span>
          </button>
        )}
      </div>
    ) : null;
  const carriedNote = carried ? (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[14px]">
        {`Kept from #${carried.number}. It doesn't run again.`}
      </p>
      <button
        type="button"
        onClick={() => openPage({ kind: "runs", runId: carried.runId })}
        className={cn(
          "text-nx-ac2 inline-flex items-center gap-0.5 font-medium hover:underline",
          touch
            ? "min-h-[38px] text-[14px]"
            : "min-h-[26px] text-[length:var(--nx-fs-sm)]"
        )}
      >
        {`Open #${carried.number}`}
        <ChevronRight aria-hidden className="h-3.5 w-3.5 flex-none" />
      </button>
    </div>
  ) : null;

  const graphView = (
    <StepGraph
      graph={graph}
      picked={picked}
      onPick={setPicked}
      now={now}
      layout={rowGraph ? "row" : "list"}
      closedDuo={mode === "duo-closed"}
    />
  );
  const gone =
    failure?.kind === "gone" ? (
      <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
        The chat that started it is no longer here.
      </p>
    ) : null;
  // Said at the top, under the title, where it is always on screen
  const staleNote = stale ? (
    <p
      data-run-stale=""
      role="status"
      className="bg-nx-b1 border-border nx-desk:text-[length:var(--nx-fs-sm)] rounded-[10px] border px-3 py-2 text-[13px]"
    >
      <span className="font-medium">Not up to date.</span> {stale}
    </p>
  ) : null;
  const panel = (
    <StepPanel
      key={isPipeline ? (step?.id ?? "none") : undefined}
      data={stepData ?? data}
      step={step}
      now={now}
      touch={touch}
      short={mode === "duo-closed"}
      onOpenChat={isPipeline ? null : openChat}
      onOpenAgent={openAgent}
      onOpenJobChat={jobChat}
      onRefetch={() => void refetch()}
      progress={stepFacts?.progress ?? null}
      note={
        stepFacts && data.pipeline && run.project ? (
          <>
            {carriedNote}
            <WatchSimButton
              facts={stepFacts}
              run={run.sourceId}
              machine={run.machine}
              touch={touch}
            />
            <PipelineStepExtra
              facts={stepFacts}
              index={stepIndex}
              answer={data.pipeline.answers?.[`s${stepIndex}`] ?? null}
              run={{
                id: run.sourceId,
                file: data.pipeline.facts.file,
                project: run.project.id,
                live: run.state === "running" || run.state === "waiting",
              }}
              touch={touch}
              now={now}
              onAnswered={() => void refetch()}
            />
          </>
        ) : (
          carriedNote
        )
      }
      pipelineStep={isPipeline}
    />
  );
  const aside = (
    <>
      <EarlierRuns
        earlier={data.earlier}
        usual={live ? data.usual : null}
        now={now}
        touch={touch}
        title={isPipeline ? "Earlier runs of this pipeline" : undefined}
      />
      <AboutRun
        run={run}
        now={now}
        bar={bar}
        onOpenChat={openChat}
        onOpenPipeline={
          run.pipeline && run.project
            ? () =>
                setPipelineAt({
                  project: run.project!.id,
                  file: run.pipeline!.file,
                  machine: run.pipeline!.home
                    ? {
                        id: run.pipeline!.home.machineId,
                        name: run.pipeline!.home.machineName,
                      }
                    : null,
                })
            : null
        }
      />
    </>
  );
  const extra =
    agentsLine(data) ??
    (run.pipeline ? `Version ${run.pipeline.version}` : null);
  // A command that is a pipeline's step links to that pipeline run
  const partOf = data.partOf ? (
    <button
      type="button"
      onClick={() => openPage({ kind: "runs", runId: data.partOf!.runId })}
      className={cn(
        "text-nx-ac2 inline-flex max-w-full min-w-0 items-center gap-0.5 self-start font-medium hover:underline",
        bar
          ? "min-h-[26px] text-[length:var(--nx-fs-sm)]"
          : "min-h-[38px] text-[14px]"
      )}
    >
      <span className="truncate">{`Part of ${data.partOf.title}`}</span>
      <ChevronRight aria-hidden className="h-3.5 w-3.5 flex-none" />
    </button>
  ) : null;
  // The pipeline's dialogs: "Run again" asks first; its sheet
  const pipelineDialogs = isPipeline && (
    <>
      {data.pipeline && (
        <PipelineConfirmDialog
          open={pipelineAgain}
          onClose={() => setPipelineAgain(false)}
          input={{
            name: data.pipeline.definition.name,
            machine:
              run.machine.id === "hub" ? "this server" : run.machine.name,
            codeName: data.pipeline.facts.codeFrom.name,
            approved: ownerApproved(data.pipeline.facts.allowedBy),
            again: {
              number: data.pipeline.facts.number,
              version: data.pipeline.facts.version,
            },
            copy: data.pipeline.facts.space,
            home: !!data.pipeline.facts.home,
          }}
          steps={data.pipeline.definition.steps}
          run={() => runPipelineAgain(run.sourceId, data.pipeline!.facts.hash)}
        />
      )}
      {data.pipeline && pipelineFrom && (
        <PipelineConfirmDialog
          open
          onClose={() => setPipelineFrom(null)}
          input={{
            name: data.pipeline.definition.name,
            machine: machineWord,
            codeName: data.pipeline.facts.codeFrom.name,
            approved: ownerApproved(data.pipeline.facts.allowedBy),
            again: {
              number: data.pipeline.facts.number,
              version: data.pipeline.facts.version,
            },
            againFrom: {
              step: pipelineFrom.name,
              number: data.pipeline.facts.number,
              first: data.pipeline.definition.steps
                .slice(0, pipelineFrom.index)
                .every((s) => s.uses !== undefined),
            },
          }}
          steps={data.pipeline.definition.steps.slice(pipelineFrom.index)}
          stepsFrom={pipelineFrom.index}
          run={() =>
            runPipelineAgainFrom(
              run.sourceId,
              data.pipeline!.facts.hash,
              pipelineFrom.index
            )
          }
          onRefused={(e) => {
            // Only a copy that is gone or taken hides the button; any
            // other refusal keeps the server's own words in the dialog
            if (
              e instanceof PipelineError &&
              (e.conflict === "copy_gone" || e.conflict === "copy_taken")
            ) {
              setFromRefused(run.id);
              void refetch();
            }
          }}
        />
      )}
      <PipelineCancelDialog
        open={pipelineCancel}
        onClose={() => setPipelineCancel(false)}
        onCancelRun={() => void pipelineStop(run)}
      />
      <PipelinesSheet
        open={pipelineAt !== null}
        onClose={() => setPipelineAt(null)}
        at={pipelineAt}
        defaultSession={null}
      />
    </>
  );

  if (bar || mode === "desktop")
    return (
      <div
        ref={root}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-runs-page
        className={cn(
          "flex min-h-0 flex-1 flex-col outline-none",
          stale && STILL
        )}
      >
        <header
          className={cn(
            "border-border flex flex-none items-center gap-2.5 overflow-hidden border-b px-3.5",
            bar ? "h-[var(--nx-topbar)]" : "h-[56px]"
          )}
        >
          {!column && <BackButton bar />}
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
          <h1
            className="min-w-0 flex-shrink truncate text-[0.875rem] font-semibold"
            title={run.title}
          >
            {run.title}
          </h1>
          <WhereChip run={run} />
          <span className="min-w-0 flex-1" />
          <div className="flex flex-none items-center gap-2">
            <HeaderButtons buttons={buttons} bar />
          </div>
        </header>
        <div className="@container min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          <div className="flex flex-col gap-2 px-4 pt-2.5">
            {staleNote}
            <FactsLine
              run={run}
              now={now}
              usual={data.usual}
              extra={extra}
              onOpenChat={openChat}
              touch={false}
            />
            {partOf}
            {copyNote}
          </div>
          <div
            className={cn(
              "grid min-w-0 grid-cols-1",
              withAside && "@min-[1000px]:grid-cols-[minmax(0,1fr)_280px]"
            )}
          >
            <div className="min-w-0">
              {graphView}
              <div className="border-border border-t" />
              <div className="flex min-w-0 flex-col gap-3 px-4 pt-3 pb-8">
                {panel}
                {gone}
              </div>
            </div>
            <aside
              className={cn(
                "flex min-w-0 flex-col gap-5 px-4 pb-8",
                withAside &&
                  "@min-[1000px]:border-border @min-[1000px]:border-l @min-[1000px]:pt-4"
              )}
            >
              {aside}
            </aside>
          </div>
        </div>
        {pipelineDialogs}
      </div>
    );

  // Touch: a header that wraps, the steps, the panel, then the rest; the
  // actions in a bar at the foot (at most two, in one row; "Open the chat"
  // is the meta line's "from <chat>" then)
  const footButtons = footActions(buttons, {
    openInMeta: !!openChat && !!run.startedBy,
  });
  const header = (
    <header className="flex min-w-0 flex-none flex-col gap-2">
      <div className="flex min-w-0 items-start gap-1">
        {!column && <BackButton bar={false} />}
        <div className="flex min-w-0 flex-1 flex-col pt-1.5">
          <h1
            className="truncate text-[20px] leading-tight font-semibold"
            title={run.title}
          >
            {run.title}
          </h1>
          <p className="text-muted-foreground flex min-w-0 items-center text-[13px]">
            <span className="flex-none">
              {[run.machine.name, durationCell(run, now)]
                .filter(Boolean)
                .join(" · ")}
            </span>
            {run.startedBy && (
              <>
                <span aria-hidden className="flex-none">
                  &nbsp;·&nbsp;
                </span>
                {openChat ? (
                  <button
                    type="button"
                    onClick={openChat}
                    aria-label={`Open the chat that started it: ${run.startedBy.name}`}
                    className="text-nx-ac2 -my-3 inline-flex min-h-[38px] min-w-0 items-center font-medium"
                  >
                    <span className="truncate">{`from ${run.startedBy.name}`}</span>
                    <ChevronRight
                      aria-hidden
                      className="h-3.5 w-3.5 flex-none"
                    />
                  </button>
                ) : (
                  <span className="truncate">{`from ${run.startedBy.name}`}</span>
                )}
              </>
            )}
          </p>
        </div>
      </div>
      <div className="flex min-w-0">
        <WhereChip run={run} wrap />
      </div>
      {partOf}
      {staleNote}
      {extra && <p className="text-[14px]">{extra}</p>}
      {copyNote}
      {data.usual && live && run.state !== "queued" && (
        <p className="text-muted-foreground text-[14px]">
          {usualText(
            data.usual,
            run.source === "command" ||
              run.source === "job" ||
              run.source === "pipeline"
              ? run.machine.name
              : null
          )}
        </p>
      )}
    </header>
  );
  const foot =
    footButtons.length > 0 ? (
      <div
        className={cn(
          "border-border flex flex-none flex-row flex-wrap gap-2 border-t pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] [&>button]:min-w-0 [&>button]:flex-auto",
          mode === "duo-closed" ? "pr-2 pl-5" : "px-5"
        )}
      >
        <HeaderButtons buttons={footButtons} bar={false} />
      </div>
    ) : null;
  return (
    <TouchRun
      rootRef={root}
      onKeyDown={onKeyDown}
      still={!!stale}
      mode={mode}
      header={header}
      graph={graphView}
      rowGraph={rowGraph}
      panel={
        <>
          {panel}
          {gone}
        </>
      }
      aside={aside}
      foot={
        <>
          {foot}
          {pipelineDialogs}
        </>
      }
    />
  );
}

/**
 * The run on a touch screen: one column, or on the open Duo two pages with
 * nothing across the fold (its header, steps and earlier runs on the left;
 * the picked step and the actions on the right)
 */
function TouchRun({
  rootRef,
  onKeyDown,
  still,
  mode,
  header,
  graph,
  rowGraph,
  panel,
  aside,
  foot,
}: {
  rootRef: React.RefObject<HTMLDivElement | null>;
  onKeyDown: (e: React.KeyboardEvent) => void;
  /** As last read: nothing spins */
  still: boolean;
  mode: ReturnType<typeof useRunsLayout>["mode"];
  header: React.ReactNode;
  graph: React.ReactNode;
  rowGraph: boolean;
  panel: React.ReactNode;
  aside: React.ReactNode;
  foot: React.ReactNode;
}) {
  const spread = useRef<HTMLDivElement>(null);
  const pages = useSpreadPages(spread, useSpreadFold());
  const scroll =
    "flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain pb-6";
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      data-runs-page
      className={cn(
        "flex min-h-0 flex-1 flex-col outline-none",
        still && STILL
      )}
    >
      <div ref={spread} className="flex min-h-0 flex-1 flex-col">
        {pages ? (
          <div className="flex min-h-0 flex-1">
            <div
              className={cn(scroll, "flex-none px-5 pt-5")}
              style={{ width: pages.left }}
            >
              {header}
              <div className="-mx-5 min-w-0">{graph}</div>
              {aside}
            </div>
            <div aria-hidden style={{ width: pages.gutter }} />
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div className={cn(scroll, "px-5 pt-5")}>{panel}</div>
              {foot}
            </div>
          </div>
        ) : (
          <>
            <div className={cn(scroll, pagePad(mode))}>
              {header}
              <div className={cn("min-w-0", rowGraph && "-mx-4")}>{graph}</div>
              {panel}
              {aside}
            </div>
            {foot}
          </>
        )}
      </div>
    </div>
  );
}
