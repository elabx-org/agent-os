"use client";

import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Markdown } from "@/components/Markdown";
import { confirmAction } from "@/components/ui/confirm";
import { deleteResearch, stopResearch } from "@/data/asks";
import { runKeys } from "@/data/runs";
import { sourcesText } from "@/lib/asks/prompt";
import { isLive } from "@/lib/runs/format";
import type { RunPageData } from "@/lib/runs/page";
import type { RunView } from "@/lib/runs/types";
import { cn } from "@/lib/utils";
import { backPage } from "@/stores/workspacePage";
import { BackButton, FactsLine, WhereChip } from "./RunHeader";
import { durationCell } from "./RunRow";
import { pagePad, useRunsLayout } from "./layout";

/** Copy, with the old way when the clipboard call is refused */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

interface Action {
  id: string;
  label: string;
  busyLabel?: string;
  tone: "primary" | "secondary" | "danger";
  onClick: () => void;
}

/**
 * A research run (Labs' Research): its question, a plain progress line
 * while it works (and the question its chat waits on), then the report
 * with its sources; Open the chat, Copy report, Stop or Delete
 */
export function ResearchDetail({
  data,
  run,
  now,
  onOpenChat,
  onRefetch,
}: {
  data: RunPageData;
  run: RunView;
  now: number;
  /** Opens its chat, while AgentOS still lists it */
  onOpenChat: (() => void) | null;
  onRefetch: () => void;
}) {
  const { bar, column, mode } = useRunsLayout();
  const client = useQueryClient();
  const root = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState<"stop" | "delete" | null>(null);
  const facts = data.research ?? null;
  const live = isLive(run.state);
  const report = facts?.report ?? null;
  const desk = bar || mode === "desktop";

  const stop = async () => {
    const ok = await confirmAction({
      title: "Stop this research?",
      message: "Its chat ends now. What it wrote so far is not kept.",
      confirmLabel: "Stop",
      cancelLabel: "Keep going",
      destructive: true,
    });
    if (!ok) return;
    setBusy("stop");
    try {
      await stopResearch(run.sourceId);
      await client.invalidateQueries({ queryKey: runKeys.all });
      onRefetch();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "It wasn't stopped.");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    const ok = await confirmAction({
      title: "Delete this research?",
      message:
        "The report and its folder on this server go. This can't be undone.",
      confirmLabel: "Delete",
      cancelLabel: "Keep it",
      destructive: true,
    });
    if (!ok) return;
    setBusy("delete");
    try {
      await deleteResearch(run.sourceId);
      await client.invalidateQueries({ queryKey: runKeys.all });
      toast.success("Deleted");
      backPage();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "It wasn't deleted.");
      setBusy(null);
    }
  };

  const copy = async () => {
    if (!report) return;
    if (await copyText(report)) toast.success("Report copied");
    else toast.error("Could not copy the report.");
  };

  const actions: Action[] = [];
  if (onOpenChat)
    actions.push({
      id: "open",
      label: "Open the chat",
      tone: live ? "primary" : "secondary",
      onClick: onOpenChat,
    });
  if (report)
    actions.push({
      id: "copy",
      label: "Copy report",
      tone: "primary",
      onClick: () => void copy(),
    });
  if (live)
    actions.push({
      id: "stop",
      label: busy === "stop" ? "Stopping…" : "Stop",
      tone: "danger",
      onClick: () => void stop(),
    });
  else
    actions.push({
      id: "delete",
      label: busy === "delete" ? "Deleting…" : "Delete",
      tone: "danger",
      onClick: () => void remove(),
    });

  const buttons = (
    <>
      {actions.map((a) => (
        <button
          key={a.id}
          type="button"
          disabled={busy !== null}
          onClick={a.onClick}
          className={cn(
            "pill focus-visible:ring-ring min-w-0 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
            a.tone === "primary" && "pill-primary",
            a.tone === "secondary" && "pill-secondary",
            a.tone === "danger" &&
              "text-nx-bad border-border border bg-transparent",
            desk
              ? "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
              : "h-[44px] px-4 text-[15px]"
          )}
        >
          <span className="block truncate">{a.label}</span>
        </button>
      ))}
    </>
  );

  const text = desk
    ? "nx-desk:text-[length:var(--nx-fs)] text-[14px]"
    : "text-[15px]";
  const card =
    "bg-nx-b1 border-border flex min-w-0 flex-col gap-2 rounded-[10px] border px-3 py-2.5";

  const body = (
    <div className="flex min-w-0 flex-col gap-3">
      {facts && (
        <section aria-label="Question" className={card}>
          <h2 className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] font-semibold">
            {facts.depth === "thorough"
              ? "Question, thorough"
              : "Question, quick"}
          </h2>
          <p
            className={cn(text, "[overflow-wrap:anywhere] whitespace-pre-wrap")}
          >
            {facts.question}
          </p>
        </section>
      )}
      {facts?.progress && (
        <p
          role="status"
          className={cn(text, "text-muted-foreground [overflow-wrap:anywhere]")}
        >
          {facts.progress}
        </p>
      )}
      {run.state === "waiting" && (
        <div
          data-research-asking=""
          className="bg-nx-warn-bg border-border flex min-w-0 flex-col items-start gap-2 rounded-[10px] border px-3 py-2.5"
        >
          <p className={cn(text, "[overflow-wrap:anywhere]")}>
            <span className="font-medium">It is asking: </span>
            {facts?.asking ?? "permission for something"}
          </p>
          {onOpenChat && (
            <button
              type="button"
              onClick={onOpenChat}
              className={cn(
                "text-nx-ac2 inline-flex max-w-full min-w-0 items-center gap-0.5 font-medium hover:underline",
                desk
                  ? "min-h-[26px] text-[length:var(--nx-fs-sm)]"
                  : "min-h-[44px] text-[15px]"
              )}
            >
              <span className="truncate">Open the chat to answer</span>
              <ChevronRight aria-hidden className="h-3.5 w-3.5 flex-none" />
            </button>
          )}
        </div>
      )}
      {run.state === "failed" && facts?.error && !report && (
        <p
          role="alert"
          className={cn(text, "text-nx-bad [overflow-wrap:anywhere]")}
        >
          {facts.error}
        </p>
      )}
      {report ? (
        <section aria-label="Report" className="flex min-w-0 flex-col gap-2">
          <h2 className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] font-semibold">
            {`Report, ${sourcesText(facts?.sources ?? 0)}`}
          </h2>
          <div className="bg-card min-w-0 overflow-x-auto rounded-[10px] px-3 py-3 [overflow-wrap:anywhere]">
            <Markdown
              text={report}
              className={cn("max-w-[72ch]", !desk && "text-[15px]")}
            />
          </div>
        </section>
      ) : (
        !live &&
        run.state !== "failed" && (
          <p className={cn(text, "text-muted-foreground")}>
            There is no report.
          </p>
        )
      )}
    </div>
  );

  if (desk)
    return (
      <div ref={root} data-runs-page className="flex min-h-0 flex-1 flex-col">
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
          <div className="flex min-w-0 flex-none items-center gap-2">
            {buttons}
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          <div className="flex min-w-0 flex-col gap-3 px-4 pt-2.5 pb-8">
            <FactsLine
              run={run}
              now={now}
              usual={null}
              onOpenChat={null}
              touch={false}
            />
            {body}
          </div>
        </div>
      </div>
    );

  return (
    <div
      ref={root}
      data-runs-page
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain pb-[calc(1.5rem+env(safe-area-inset-bottom))]",
        pagePad(mode)
      )}
    >
      <header className="flex min-w-0 flex-none flex-col gap-2">
        <div className="flex min-w-0 items-start gap-1">
          {!column && <BackButton bar={false} />}
          <div className="flex min-w-0 flex-1 flex-col pt-1.5">
            <h1
              className="text-[20px] leading-tight font-semibold [overflow-wrap:anywhere]"
              title={run.title}
            >
              {run.title}
            </h1>
            <p className="text-muted-foreground truncate text-[13px]">
              {[run.machine.name, durationCell(run, now)]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
        </div>
        <div className="flex min-w-0">
          <WhereChip run={run} wrap />
        </div>
        <div className="flex min-w-0 flex-wrap gap-2 [&>button]:max-w-full">
          {buttons}
        </div>
      </header>
      {body}
    </div>
  );
}
