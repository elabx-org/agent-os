"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Markdown } from "@/components/Markdown";
import { confirmAction } from "@/components/ui/confirm";
import {
  deleteResearch,
  pickAnswer,
  revealNames,
  stopResearch,
} from "@/data/asks";
import { runKeys } from "@/data/runs";
import {
  revealLine,
  type CompareAnswer,
  type CompareView,
} from "@/lib/asks/compare";
import { durationText, isLive } from "@/lib/runs/format";
import type { RunPageData } from "@/lib/runs/page";
import type { RunView } from "@/lib/runs/types";
import { cn } from "@/lib/utils";
import { backPage } from "@/stores/workspacePage";
import { BackButton, FactsLine, WhereChip } from "./RunHeader";
import { durationCell } from "./RunRow";
import { pagePad, useRunsLayout } from "./layout";

interface Action {
  id: string;
  label: string;
  tone: "primary" | "secondary" | "danger";
  onClick: () => void;
}

/** Columns by how many answers there are and how wide the page is */
const GRID: Record<number, string> = {
  2: "@min-[700px]:grid-cols-2",
  3: "@min-[700px]:grid-cols-2 @min-[1050px]:grid-cols-3",
  4: "@min-[700px]:grid-cols-2 @min-[1400px]:grid-cols-4",
};

/** What the card says of where its answer is */
function stateLine(a: CompareAnswer): string | null {
  switch (a.state) {
    case "queued":
      return "Waiting to start";
    case "running":
      return "Working";
    case "waiting":
      return `Asking: ${a.asking ?? "permission for something"}`;
    case "failed":
      return `Failed: ${a.error ?? "it stopped"}`;
    case "stopped":
      return "Stopped";
    case "done":
      return null;
  }
}

/**
 * A comparison (Labs' Compare models): its prompt, then one card per
 * answer as A, B, C… with the names hidden; Pick or Show names without
 * picking once every answer is in, then each card's model, the pick
 * marked, and its chat. Stop while it runs, Delete once it is over
 */
export function CompareDetail({
  data,
  run,
  now,
  onOpenSession,
  onRefetch,
}: {
  data: RunPageData;
  run: RunView;
  now: number;
  onOpenSession: (sessionId: string) => void;
  onRefetch: () => void;
}) {
  const { bar, column, mode } = useRunsLayout();
  const client = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const view: CompareView | null = data.compare ?? null;
  const live = isLive(run.state);
  const desk = bar || mode === "desktop";
  const over = !!view && !live;
  const canPick = over && !view.revealed;

  const refresh = async () => {
    await client.invalidateQueries({ queryKey: runKeys.all });
    await client.invalidateQueries({ queryKey: ["asks", "models"] });
    onRefetch();
  };

  const act = async (id: string, work: () => Promise<void>, fail: string) => {
    setBusy(id);
    try {
      await work();
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : fail);
    } finally {
      setBusy(null);
    }
  };

  const stop = async () => {
    const ok = await confirmAction({
      title: "Stop this comparison?",
      message:
        "The chats still working end now. The answers already in are kept.",
      confirmLabel: "Stop",
      cancelLabel: "Keep going",
      destructive: true,
    });
    if (ok)
      await act("stop", () => stopResearch(run.sourceId), "It wasn't stopped.");
  };

  const remove = async () => {
    const ok = await confirmAction({
      title: "Delete this comparison?",
      message:
        "Its answers and its folder on this server go. This can't be undone.",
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

  const pick = (a: CompareAnswer) =>
    act(
      `pick-${a.position}`,
      () => pickAnswer(run.sourceId, a.position),
      "The pick wasn't saved."
    );

  const reveal = () =>
    act(
      "reveal",
      () => revealNames(run.sourceId),
      "The names could not be shown."
    );

  const actions: Action[] = [];
  if (canPick)
    actions.push({
      id: "reveal",
      label: busy === "reveal" ? "Showing…" : "Show names without picking",
      tone: "secondary",
      onClick: () => void reveal(),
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

  const buttonSize = desk
    ? "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
    : "h-[44px] px-4 text-[15px]";
  const buttons = (
    <>
      {actions.map((a) => (
        <button
          key={a.id}
          type="button"
          disabled={busy !== null}
          onClick={a.onClick}
          className={cn(
            "pill focus-visible:ring-ring max-w-full min-w-0 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
            a.tone === "primary" && "pill-primary",
            a.tone === "secondary" && "pill-secondary",
            a.tone === "danger" &&
              "text-nx-bad border-border border bg-transparent",
            buttonSize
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
  const small =
    "text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px]";
  const card =
    "bg-nx-b1 border-border flex min-w-0 flex-col gap-2 rounded-[10px] border px-3 py-2.5";

  const answerCard = (a: CompareAnswer) => {
    const line = stateLine(a);
    return (
      <section
        key={a.position}
        aria-label={`Answer ${a.letter}`}
        data-compare-answer={a.letter}
        className={cn(card, a.picked && "border-primary border-2")}
      >
        <header className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h2
            className={cn(
              "font-semibold",
              desk ? "text-[length:var(--nx-fs)]" : "text-[16px]"
            )}
          >
            {`Answer ${a.letter}`}
          </h2>
          {a.name && (
            <span className={cn(text, "min-w-0 [overflow-wrap:anywhere]")}>
              {a.name}
            </span>
          )}
          {a.picked && (
            <span className="bg-primary text-primary-foreground rounded-full px-2 py-0.5 text-[12px] font-medium">
              Your pick
            </span>
          )}
          {a.durationMs !== null && (
            <span className={cn(small, "tabular-nums")}>
              {durationText(a.durationMs)}
            </span>
          )}
        </header>
        {line && (
          <p
            role={a.state === "failed" ? "alert" : undefined}
            className={cn(
              text,
              "[overflow-wrap:anywhere]",
              a.state === "failed"
                ? "text-nx-bad"
                : a.state === "waiting"
                  ? "text-nx-warn"
                  : "text-muted-foreground"
            )}
          >
            {line}
          </p>
        )}
        {a.state === "waiting" && !view?.revealed && (
          <p className={cn(small, "[overflow-wrap:anywhere]")}>
            {`Answer it in its chat, Compare ${a.letter}, in the sidebar.`}
          </p>
        )}
        {a.answer && (
          <div className="bg-card min-w-0 overflow-x-auto rounded-[8px] px-3 py-2.5 [overflow-wrap:anywhere]">
            <Markdown text={a.answer} className={cn(!desk && "text-[15px]")} />
          </div>
        )}
        {a.mayNameModel && !view?.revealed && (
          <p className={small}>This answer may name its model.</p>
        )}
        {(canPick && a.answer) || a.sessionId ? (
          <div className="mt-auto flex min-w-0 flex-wrap gap-2 pt-1">
            {canPick && a.answer && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void pick(a)}
                className={cn(
                  "pill pill-primary focus-visible:ring-ring max-w-full min-w-0 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
                  buttonSize
                )}
              >
                <span className="block truncate">
                  {busy === `pick-${a.position}`
                    ? "Saving…"
                    : `Pick ${a.letter}`}
                </span>
              </button>
            )}
            {a.sessionId && (
              <button
                type="button"
                onClick={() => onOpenSession(a.sessionId!)}
                className={cn(
                  "text-nx-ac2 inline-flex max-w-full min-w-0 items-center gap-0.5 font-medium hover:underline",
                  desk
                    ? "min-h-[26px] text-[length:var(--nx-fs-sm)]"
                    : "min-h-[44px] text-[15px]"
                )}
              >
                <span className="truncate">Open the chat</span>
                <ChevronRight aria-hidden className="h-3.5 w-3.5 flex-none" />
              </button>
            )}
          </div>
        ) : null}
      </section>
    );
  };

  const body = (
    <div className="@container flex min-w-0 flex-col gap-3">
      {view && (
        <section aria-label="Prompt" className={card}>
          <h2 className={cn(small, "font-semibold")}>Prompt</h2>
          <p
            className={cn(text, "[overflow-wrap:anywhere] whitespace-pre-wrap")}
          >
            {view.question}
          </p>
        </section>
      )}
      {view?.progress && (
        <p
          role="status"
          className={cn(text, "text-muted-foreground [overflow-wrap:anywhere]")}
        >
          {view.progress}
        </p>
      )}
      {view?.revealed && (
        <p
          role="status"
          className={cn(text, "font-medium [overflow-wrap:anywhere]")}
        >
          {revealLine(view)}
        </p>
      )}
      {canPick && view.answers.some((a) => a.answer) && (
        <p className={cn(text, "text-muted-foreground")}>
          Read the answers, then pick the best one. The names show once you
          pick.
        </p>
      )}
      {run.state === "failed" && view?.error && (
        <p
          role="alert"
          className={cn(text, "text-nx-bad [overflow-wrap:anywhere]")}
        >
          {view.error}
        </p>
      )}
      {view && (
        <div
          className={cn(
            "grid min-w-0 grid-cols-1 items-start gap-3",
            GRID[view.answers.length] ?? GRID[4]
          )}
        >
          {view.answers.map(answerCard)}
        </div>
      )}
    </div>
  );

  if (desk)
    return (
      <div data-runs-page className="flex min-h-0 flex-1 flex-col">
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
          <div className="flex min-w-0 flex-shrink items-center gap-2">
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
