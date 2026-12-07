"use client";

import { ChevronLeft } from "lucide-react";
import { useAutomation } from "@/data/automations";
import { nextText, runDayText, scheduleText } from "@/lib/automations/rules";
import { summaryLines } from "@/lib/automations/notify";
import {
  NOTIFY_LABEL,
  PERMISSION_LABEL,
  type Automation,
  type AutomationRun,
} from "@/lib/automations/types";
import { cn } from "@/lib/utils";
import { PILL } from "@/components/Runs/PipelineConfirm";

export interface AutomationActions {
  toggle: () => void;
  /** Try it once: now, outside its schedule */
  tryOnce: () => void;
  edit: () => void;
  remove: () => void;
  /** Opens a run's chat, when it can be opened from here */
  openRun: (run: AutomationRun) => (() => void) | null;
  busy: boolean;
}

const RUN_DOT: Record<AutomationRun["state"], string> = {
  starting: "bg-sky-500",
  started: "bg-sky-500",
  done: "bg-emerald-500",
  failed: "bg-red-500",
  skipped: "bg-nx-t3",
};

/** One fact: its label, then its words */
function Fact({
  label,
  children,
  touch,
}: {
  label: string;
  children: React.ReactNode;
  touch: boolean;
}) {
  return (
    <div className="flex min-w-0 gap-3 py-1.5">
      <dt
        className={cn(
          "text-nx-t3 w-[88px] flex-none",
          touch ? "text-[14px]" : "text-[length:var(--nx-fs-sm)]"
        )}
      >
        {label}
      </dt>
      <dd
        className={cn(
          "min-w-0 flex-1 [overflow-wrap:anywhere]",
          touch ? "text-[15px]" : "text-[length:var(--nx-fs)]"
        )}
      >
        {children}
      </dd>
    </div>
  );
}

/**
 * One automation: when, where, its permission and when it stops, what it
 * sends (as written, plain text), when it tells you, Pause or Turn on, Try
 * it once, Edit, Delete, and its runs, newest first, each with who started
 * it and what its chat said
 */
export function AutomationDetail({
  automation: a,
  machineName,
  timeZone,
  actions,
  touch,
  onBack,
  pad,
}: {
  automation: Automation;
  machineName: string;
  timeZone: string;
  actions: AutomationActions;
  touch: boolean;
  onBack?: () => void;
  pad: string;
}) {
  const query = useAutomation(a.id);
  const runs = query.data?.runs ?? [];
  const started = runs.filter(
    (r) => r.state === "started" || r.state === "done"
  ).length;
  const failed = runs.filter((r) => r.state === "failed").length;
  const now = Date.now();
  return (
    <div
      data-automation-detail={a.id}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain pb-[calc(1.5rem+env(safe-area-inset-bottom))]",
        pad
      )}
    >
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to automations"
          className="text-muted-foreground active:bg-accent -mb-2 -ml-2 flex h-[44px] w-[44px] flex-none items-center justify-center rounded-full"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
      )}
      <div className="flex min-w-0 flex-col gap-1">
        <h2
          className={cn(
            "font-semibold [overflow-wrap:anywhere]",
            touch ? "text-[20px]" : "text-[length:var(--nx-fs-lg,15px)]"
          )}
        >
          {a.name}
        </h2>
        <p className="text-nx-t3 text-[13px]">
          {a.pausedWhy && !a.enabled ? (
            <span className="text-nx-warn">{a.pausedWhy}</span>
          ) : (
            `Next: ${nextText(a, now, timeZone)}`
          )}
        </p>
      </div>
      <dl className="border-nx-ln flex min-w-0 flex-col border-y py-1.5">
        <Fact label="When" touch={touch}>
          {scheduleText(a.schedule)}
          {a.schedule.kind !== "manual" && (
            <span className="text-nx-t3"> · {timeZone}</span>
          )}
        </Fact>
        <Fact label="Where" touch={touch}>
          {machineName}
          {a.projectName ? ` · ${a.projectName}` : ""}
        </Fact>
        <Fact label="Permission" touch={touch}>
          {PERMISSION_LABEL[a.permission]}
        </Fact>
        <Fact label="Tells you" touch={touch}>
          <span data-automation-notify={a.notify}>
            {NOTIFY_LABEL[a.notify]}
          </span>
        </Fact>
        <Fact label="Stops" touch={touch}>
          After 3 failures in a row. Offline: waits up to 2 hours.
        </Fact>
      </dl>
      <div className="flex min-w-0 flex-wrap gap-2">
        <button
          type="button"
          disabled={actions.busy}
          onClick={actions.toggle}
          className={cn(PILL, "pill-secondary")}
        >
          {a.enabled ? "Pause" : "Turn on"}
        </button>
        <button
          type="button"
          data-automation-try
          disabled={actions.busy || a.running}
          onClick={actions.tryOnce}
          title="Runs it now, once. Its schedule stays as it is."
          className={cn(PILL, "pill-secondary")}
        >
          {a.running ? "Starting…" : "Try it once"}
        </button>
        <button
          type="button"
          onClick={actions.edit}
          className={cn(PILL, "pill-secondary")}
        >
          Edit
        </button>
        <button
          type="button"
          onClick={actions.remove}
          className={cn(PILL, "pill-secondary text-nx-bad")}
        >
          Delete
        </button>
      </div>
      <section className="flex min-w-0 flex-col gap-1.5">
        <h3 className="text-nx-t3 text-[13px] font-medium">What it sends</h3>
        {/* Plain text, exactly as each run's chat gets it */}
        <div className="bg-nx-b1 border-nx-ln nx-desk:text-[length:var(--nx-fs-sm)] max-h-[220px] overflow-y-auto rounded-[10px] border px-3 py-2 text-[14px] [overflow-wrap:anywhere] whitespace-pre-wrap">
          {a.prompt}
        </div>
      </section>
      <section aria-label="Recent runs" className="flex min-w-0 flex-col gap-1">
        <h3 className="flex items-baseline gap-2 text-[13px] font-medium">
          <span className="text-nx-t3">Recent runs</span>
          {runs.length > 0 && (
            <span className="text-nx-t3 font-normal">
              {started} started · {failed} failed
            </span>
          )}
        </h3>
        {query.isPending && (
          <p className="text-nx-t3 text-[14px]">Reading its runs…</p>
        )}
        {!query.isPending && runs.length === 0 && (
          <p className="text-nx-t3 text-[14px]">
            No runs yet. Try it once starts one now; its schedule stays.
          </p>
        )}
        {runs.map((r) => {
          const open = actions.openRun(r);
          return (
            <div
              key={r.id}
              data-automation-run={r.state}
              data-automation-run-via={r.via === "now" ? "tried" : "schedule"}
              className="border-nx-ln flex min-h-[44px] min-w-0 items-center gap-2.5 border-b py-1.5 last:border-b-0"
            >
              <span
                aria-hidden
                className={cn(
                  "h-2 w-2 flex-none rounded-full",
                  RUN_DOT[r.state]
                )}
              />
              <div className="flex min-w-0 flex-1 flex-col">
                <span
                  className={cn(
                    "tabular-nums",
                    touch ? "text-[14px]" : "text-[length:var(--nx-fs-sm)]"
                  )}
                >
                  {runDayText(r.dueAt ?? r.startedAt, timeZone)}
                  <span className="text-nx-t3">
                    {r.via === "now" ? " · Tried by you" : " · Schedule"}
                  </span>
                </span>
                <span className="text-nx-t3 truncate text-[13px]">
                  {r.line}
                </span>
                {r.summary && (
                  <span
                    data-automation-run-summary
                    className="text-nx-t2 line-clamp-2 text-[13px] [overflow-wrap:anywhere] whitespace-pre-line"
                  >
                    {summaryLines(r.summary, 2)}
                  </span>
                )}
              </div>
              {open && (
                <button
                  type="button"
                  onClick={open}
                  className="text-primary active:bg-accent nx-desk:h-[26px] flex h-[44px] flex-none items-center rounded-full px-3 text-[14px] font-medium"
                >
                  Open chat
                </button>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
}
