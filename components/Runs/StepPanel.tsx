"use client";

import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchOn } from "@/lib/client/machine";
import { HUB_TARGET } from "@/lib/machine-marker";
import { durationText, isLive } from "@/lib/runs/format";
import type { RunPageData } from "@/lib/runs/page";
import { panelTabs, type PanelTab } from "@/lib/runs/screen";
import { stepDuration, stepWord, type RunStep } from "@/lib/runs/steps";
import type { ScriptRunLogResponse } from "@/lib/project-config-types";
import type { StepProgress } from "@/lib/pipelines/types";
import { cn } from "@/lib/utils";
import { KeptFiles } from "./KeptFiles";
import { RunLog } from "./RunLog";
import { StepIcon } from "./StepGraph";
import { StepSummary, type Jump } from "./StepSummary";

type Tab = PanelTab;

/**
 * The picked step, below the graph: its name and state, then tabs for its
 * plain summary, the log, kept files (commands) and changes (jobs)
 */
export function StepPanel({
  data,
  step,
  now,
  touch,
  short,
  onOpenChat,
  onOpenAgent,
  onOpenJobChat,
  onRefetch,
  progress = null,
  note = null,
  pipelineStep = false,
}: {
  data: RunPageData;
  step: RunStep | null;
  now: number;
  touch: boolean;
  /** The closed Duo: a shorter log */
  short: boolean;
  onOpenChat: (() => void) | null;
  onOpenAgent: ((agentId: string) => void) | null;
  onOpenJobChat: (() => void) | null;
  onRefetch: () => void;
  /** A pipeline's going step: what it is doing, in everyday words */
  progress?: StepProgress | null;
  /** Said above the tabs' content (a pipeline step kept from an earlier run) */
  note?: React.ReactNode;
  /** A step of a pipeline run */
  pipelineStep?: boolean;
}) {
  const tabs = panelTabs(data);
  const [chosen, setChosen] = useState<Tab>("summary");
  const tab = tabs.some((t) => t.id === chosen) ? chosen : "summary";
  const [jump, setJump] = useState<Jump | null>(null);
  const nonce = useRef(0);
  const tabRefs = useRef(new Map<Tab, HTMLButtonElement>());
  const { run } = data;
  const facts = run.command;

  const toLog = (text: string, fromEnd: number) => {
    nonce.current += 1;
    setJump({ text, fromEnd, nonce: nonce.current });
    setChosen("log");
  };

  const onTabKey = (e: React.KeyboardEvent) => {
    const at = tabs.findIndex((t) => t.id === tab);
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (at + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (at - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next === null) return;
    e.preventDefault();
    const id = tabs[next].id;
    setChosen(id);
    tabRefs.current.get(id)?.focus();
  };

  const took = step ? stepDuration(step, now) : null;
  const panelId = `run-panel-${tab}`;

  let body: React.ReactNode = null;
  if (tab === "summary") {
    body = (
      <StepSummary
        data={data}
        step={step}
        now={now}
        touch={touch}
        onJump={facts && !facts.log.gone ? toLog : null}
        onOpenChat={onOpenChat}
        onOpenAgent={onOpenAgent}
        onOpenJobChat={onOpenJobChat}
        progress={progress}
        pipelineStep={pipelineStep}
      />
    );
  } else if (tab === "log") {
    if (facts)
      body = (
        <RunLog
          id={run.sourceId}
          live={
            (facts.state === "running" || facts.state === "sending") &&
            !facts.offline
          }
          size={facts.log.size}
          dropped={facts.log.dropped}
          held={facts.log.held}
          gone={facts.log.gone}
          touch={touch}
          short={short}
          startOpen
          jump={jump}
        />
      );
    else if (run.source === "workflow")
      body = <Notes notes={data.notes} live={isLive(run.state)} />;
    else if (data.logKind === "script")
      body = <ScriptLog id={run.sourceId} live={isLive(run.state)} />;
  } else if (tab === "kept" && data.kept && facts) {
    body = (
      <KeptFiles
        runId={run.sourceId}
        kept={data.kept}
        live={isLive(run.state)}
        offline={facts.offline}
        touch={touch}
        onChanged={onRefetch}
      />
    );
  } else if (tab === "changes" && data.changes) {
    body = <Changes changes={data.changes} />;
  }

  return (
    <section aria-label="Step" className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        {step && (
          <div className="flex min-w-[min(100%,16rem)] flex-1 items-center gap-2">
            <StepIcon state={step.state} />
            <h2
              className="nx-desk:text-[length:var(--nx-fs)] min-w-0 truncate text-[16px] font-semibold"
              title={step.name}
            >
              {step.name}
            </h2>
            <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] flex-none text-[13px]">
              {[stepWord(step), took === null ? null : durationText(took)]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
        )}
        {tabs.length > 1 && (
          <div
            role="tablist"
            aria-label="About this step"
            onKeyDown={onTabKey}
            className="bg-foreground/[0.06] flex max-w-full flex-none gap-0.5 overflow-x-auto rounded-full p-[3px]"
          >
            {tabs.map((t) => (
              <button
                key={t.id}
                ref={(el) => {
                  if (el) tabRefs.current.set(t.id, el);
                  else tabRefs.current.delete(t.id);
                }}
                type="button"
                role="tab"
                id={`run-tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`run-panel-${t.id}`}
                tabIndex={tab === t.id ? 0 : -1}
                onClick={() => setChosen(t.id)}
                className={cn(
                  "focus-visible:ring-ring rounded-full px-3 font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none",
                  touch
                    ? "h-[38px] text-[14px]"
                    : "h-[24px] text-[length:var(--nx-fs-sm)]",
                  tab === t.id
                    ? "bg-background nx:bg-nx-b4 text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {note}
      <div
        id={panelId}
        role={tabs.length > 1 ? "tabpanel" : undefined}
        aria-labelledby={tabs.length > 1 ? `run-tab-${tab}` : undefined}
        className="min-w-0"
      >
        {body}
      </div>
    </section>
  );
}

/** A workflow's own narrator lines: text on the grey code surface */
function Notes({ notes, live }: { notes: string[] | null; live: boolean }) {
  if (!notes || notes.length === 0)
    return (
      <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] text-[15px]">
        {live
          ? "Its notes show here when the run ends."
          : "This run wrote no notes."}
      </p>
    );
  return (
    <div
      role="log"
      aria-label="Notes"
      tabIndex={0}
      className="run-log focus-visible:ring-ring nx-desk:text-[12.5px] max-h-[60vh] overflow-x-hidden overflow-y-auto rounded-[10px] px-3 py-2.5 font-mono text-[13px] leading-[1.45] [overflow-wrap:anywhere] whitespace-pre-wrap focus-visible:ring-2 focus-visible:outline-none"
    >
      {notes.map((line, i) => (
        <div key={i} className="min-h-[1.45em]">
          {line}
        </div>
      ))}
    </div>
  );
}

/** A project script's last lines, read from its own log on asking */
function ScriptLog({ id, live }: { id: string; live: boolean }) {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["runs", "scriptLog", id],
    queryFn: async () => {
      const res = await fetchOn(
        HUB_TARGET,
        `/api/script-runs/${encodeURIComponent(id)}/log?lines=50`
      );
      if (!res.ok) throw new Error(String(res.status));
      return (await res.json()) as ScriptRunLogResponse;
    },
    refetchInterval: live ? 3000 : false,
    refetchIntervalInBackground: false,
    retry: false,
  });
  if (isPending)
    return (
      <p className="text-muted-foreground text-[14px]" aria-busy>
        Loading the log…
      </p>
    );
  if (isError)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-muted-foreground text-[14px]">
          Could not load the log.
        </p>
        <button
          type="button"
          onClick={() => void refetch()}
          className="pill pill-secondary nx-desk:h-[var(--nx-btn-sm)] h-[38px] px-3 text-[14px]"
        >
          Try again
        </button>
      </div>
    );
  if (data.lines.length === 0)
    return (
      <p className="text-muted-foreground text-[14px]">It printed nothing.</p>
    );
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
        Its last{" "}
        {data.lines.length === 1 ? "line" : `${data.lines.length} lines`}
      </p>
      <div
        role="log"
        aria-label="Output"
        tabIndex={0}
        className="run-log focus-visible:ring-ring nx-desk:text-[12.5px] max-h-[60vh] overflow-x-hidden overflow-y-auto rounded-[10px] px-3 py-2.5 font-mono text-[13px] leading-[1.45] [overflow-wrap:anywhere] whitespace-pre-wrap focus-visible:ring-2 focus-visible:outline-none"
      >
        {data.lines.map((line, i) => (
          <div key={i} className="min-h-[1.45em]">
            {line}
          </div>
        ))}
      </div>
    </div>
  );
}

/** A job's changed files */
function Changes({
  changes,
}: {
  changes: NonNullable<RunPageData["changes"]>;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {changes.tooBig && (
        <p className="text-nx-bad nx-desk:text-[length:var(--nx-fs)] text-[15px]">
          Its changes were too large to bring back.
        </p>
      )}
      {changes.files.length > 0 && (
        <ul className="bg-nx-b1 border-border divide-border flex flex-col divide-y rounded-[10px] border">
          {changes.files.map((f) => (
            <li
              key={f.path}
              className="flex min-w-0 items-baseline gap-3 px-3 py-1.5"
            >
              <span className="min-w-0 flex-1 font-mono text-[13px] break-all">
                {f.path}
              </span>
              <span className="flex-none text-[13px] tabular-nums">
                <span className="text-nx-ok">+{f.added}</span>{" "}
                <span className="text-nx-bad">−{f.removed}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {changes.more > 0 && (
        <p className="text-muted-foreground text-[13px]">
          {`and ${changes.more} more ${changes.more === 1 ? "file" : "files"}`}
        </p>
      )}
      {changes.files.length === 0 && !changes.tooBig && (
        <p className="text-muted-foreground text-[15px]">It changed nothing.</p>
      )}
      {changes.patch && (
        <p className="nx-desk:text-[length:var(--nx-fs)] text-[15px]">
          Its changes are ready to bring in from its chat.
        </p>
      )}
    </div>
  );
}
