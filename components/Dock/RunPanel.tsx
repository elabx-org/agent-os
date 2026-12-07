"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import type { Session } from "@/lib/db";
import { confirmAction } from "@/components/ui/confirm";
import { RunMark } from "@/components/Runs/RunMark";
import { durationCell } from "@/components/Runs/RunRow";
import { KeptThumbs } from "@/components/Runs/KeptShots";
import { runCommandAgain } from "@/data/commands";
import { RunsError, runKeys, useRunAction, useRuns } from "@/data/runs";
import { isKeptFileView } from "@/lib/commands/keep";
import { isLive } from "@/lib/runs/format";
import type { RunView } from "@/lib/runs/types";
import { cn } from "@/lib/utils";
import { openPage } from "@/stores/workspacePage";

/** This chat's runs the panel lists, newest first */
const CHAT_RUNS = 20;

/** Why the list isn't there, in plain words */
function errorLine(error: unknown): string {
  if (error instanceof RunsError) {
    if (error.status === 404) return "Runs are off on this server.";
    if (error.status === 403)
      return "AgentOS couldn't tell it was you. Reload the page and try again.";
  }
  return "The runs couldn't be read. Try again in a moment.";
}

/**
 * The runs this chat started (and its project's latest when that isn't
 * one of them), newest first: where each stands (a failed one says the
 * step it failed at), how long it took, its kept pictures, Open run and
 * Run again where the run's own page offers it. The list is the Runs
 * page's own read: every 3 s while one is going, so a live run changes in
 * place. The dock's Run tab, and the phone's and Duo's Runs page
 */
export function RunPanel({
  session,
  touch = false,
}: {
  session: Session;
  touch?: boolean;
}) {
  const projectId = session.project_id ?? null;
  const mine = useRuns({ session: session.id, limit: CHAT_RUNS });
  const latest = useRuns({ project: projectId, limit: 1 }, !!projectId);
  const runs = mine.data?.runs ?? [];
  const projectRun = latest.data?.runs[0];
  const extra =
    projectRun && !runs.some((r) => r.id === projectRun.id) ? projectRun : null;
  const anyLive =
    runs.some((r) => isLive(r.state)) || !!(extra && isLive(extra.state));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!anyLive) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [anyLive]);

  return (
    <div
      data-nx-page=""
      data-run-panel=""
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto",
        touch ? "px-5 py-4" : "px-[18px] py-4"
      )}
    >
      {mine.isPending ? (
        <p className="text-muted-foreground text-[13px]">Reading runs…</p>
      ) : mine.isError && !mine.data ? (
        <p className="text-muted-foreground text-[13px]">
          {errorLine(mine.error)}
        </p>
      ) : runs.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          No runs from this chat yet. A command or pipeline it starts shows
          here.
        </p>
      ) : (
        runs.map((run) => (
          <RunItem key={run.id} run={run} now={now} touch={touch} />
        ))
      )}
      {extra && (
        <>
          <h3 className="text-muted-foreground mt-1 text-[12px] font-semibold">
            {`Latest in ${extra.project?.name ?? "this project"}`}
          </h3>
          <RunItem run={extra} now={now} touch={touch} />
        </>
      )}
    </div>
  );
}

function RunItem({
  run,
  now,
  touch,
}: {
  run: RunView;
  now: number;
  touch: boolean;
}) {
  const act = useRunAction();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const live = isLive(run.state);
  const facts = run.command;
  const keptFiles = facts?.kept.items.filter(isKeptFileView) ?? [];
  const took = durationCell(run, now);
  const open = () => openPage({ kind: "runs", runId: run.id });

  /** As the run's page does it: a command asks first, a pipeline shows its steps there */
  const again = async () => {
    const action = run.actions.again;
    if (!action) return;
    // Its confirmation lists every step: on its page
    if (run.source === "pipeline") return open();
    if (facts) {
      const whose =
        facts.codeFrom?.kind === "project"
          ? "the project's code"
          : "the chat's code";
      const ok = await confirmAction({
        title: "Run it again?",
        message: `Run this command again on ${run.machine.name} with ${whose} as it is now?`,
        confirmLabel: "Run again",
        cancelLabel: "Not now",
      });
      if (!ok) return;
      setBusy(true);
      try {
        await runCommandAgain(run.sourceId);
        await client.refetchQueries({ queryKey: runKeys.all });
        toast.success(`Started on ${run.machine.name}`);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "It didn't start."
        );
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    const why = await act(action);
    setBusy(false);
    if (why) toast.error(why);
    else toast.success("Started again");
  };

  const btn = cn(
    "pill pill-secondary focus-visible:ring-ring whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
    touch
      ? "h-[38px] px-3.5 text-[14px]"
      : "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
  );

  return (
    <div
      role="group"
      aria-label={`Run: ${run.title}, ${run.where}`}
      data-run-item={run.state}
      className="run-card flex min-w-0 flex-col gap-2 px-3 py-2.5"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <RunMark state={run.state} />
        <span
          className="min-w-0 flex-1 truncate text-[length:var(--nx-fs)] font-medium"
          title={run.title}
        >
          {run.title}
        </span>
        {took && (
          <span className="text-muted-foreground flex-none text-[length:var(--nx-fs-sm)] tabular-nums">
            {took}
          </span>
        )}
      </div>
      <p
        className={cn(
          "text-[length:var(--nx-fs-sm)] [overflow-wrap:anywhere]",
          run.state === "failed" ? "text-nx-bad" : "text-foreground/80"
        )}
      >
        {run.where}
      </p>
      {!live && facts?.kept.state === "done" && !facts.offline && (
        <KeptThumbs runId={run.sourceId} items={keptFiles} on onMore={open} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={open} className={btn}>
          Open run
        </button>
        {run.actions.again && !live && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void again()}
            className={btn}
          >
            {busy ? "Starting…" : "Run again"}
          </button>
        )}
      </div>
    </div>
  );
}
