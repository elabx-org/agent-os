"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSnapshot } from "valtio";
import { toast } from "sonner";
import { confirmAction } from "@/components/ui/confirm";
import { RunLog } from "@/components/Runs/RunLog";
import { RunMark } from "@/components/Runs/RunMark";
import { durationCell } from "@/components/Runs/RunRow";
import { KeptThumbs } from "@/components/Runs/KeptShots";
import { useTabMachineId } from "@/data/machines";
import { RunPageError, useRunAction, useRunPage, useRuns } from "@/data/runs";
import { useViewport } from "@/hooks/useViewport";
import type { ResultItem, ToolItem } from "./rows";
import { isKeptFileView } from "@/lib/commands/keep";
import { HUB_TARGET } from "@/lib/machine-marker";
import {
  isRunCommandTool,
  pairCalls,
  runIdFromPreview,
  type CardRun,
} from "@/lib/runs/card";
import { isLive } from "@/lib/runs/format";
import { usualText } from "@/lib/runs/history";
import type { RunView } from "@/lib/runs/types";
import { cn } from "@/lib/utils";
import { placesStore } from "@/stores/places";
import {
  registerRunCard,
  runCardCalls,
  runCardsStore,
  unregisterRunCard,
} from "@/stores/runCards";
import { openPage } from "@/stores/workspacePage";

/** A run_command call, unless its answer named no run (it was refused) */
export function drawsRunCard(line: {
  tool: ToolItem;
  result?: ResultItem;
}): boolean {
  return (
    isRunCommandTool(line.tool.name) &&
    (!line.result || !!runIdFromPreview(line.result.preview))
  );
}

/**
 * Whether this chat draws run cards: only with Runs on, and only for a chat
 * on this server (only a chat here can start a command run). Asks nothing
 */
export function useRunCards(): boolean {
  const { runs } = useSnapshot(placesStore);
  const tab = useTabMachineId();
  return runs && (!tab || tab === HUB_TARGET);
}

/** A call this long ago with no answer and no run found has none to show */
const FIND_MS = 120_000;

/**
 * A run_command call drawn as its run: its title, where it stands in the
 * same words as its page, how long it took, the usual time, its log on
 * asking, "Open the run" and Stop. It follows the run while it is on screen
 * and going, and stops asking once it is over or scrolled away. Until its
 * run is found, and when it can't be (deleted after 14 days, another
 * server's chat), the tool's own line is drawn as without Runs
 */
export function RunCard({
  sessionId,
  tool,
  result,
  fallback,
}: {
  sessionId: string;
  tool: ToolItem;
  result?: ResultItem;
  /** The call's own line, as the chat draws it without Runs */
  fallback: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [busy, setBusy] = useState(false);
  const { isTouch } = useViewport();
  const act = useRunAction();
  const ts = Date.parse(tool.ts) || 0;
  const knownId = runIdFromPreview(result?.preview);
  const { bySession } = useSnapshot(runCardsStore);

  // On screen (or nearly): only then does it ask
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => setVisible(entries.some((e) => e.isIntersecting)),
      { rootMargin: "200px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Known to the chat's other cards, so parallel calls pair in order
  useEffect(() => {
    registerRunCard(sessionId, {
      toolId: tool.id,
      ts,
      machine: tool.summary,
      runId: knownId,
    });
  }, [sessionId, tool.id, ts, tool.summary, knownId]);
  useEffect(
    () => () => unregisterRunCard(sessionId, tool.id),
    [sessionId, tool.id]
  );

  // Every card of this chat shares the one list read
  const [asking, setAsking] = useState(true);
  const list = useRuns(
    { sources: ["command"], session: sessionId, limit: 50 },
    visible && asking
  );
  const runs = list.data?.runs;
  const pairs = useMemo(() => {
    const own: CardRun[] = (runs ?? [])
      .filter((r) => r.command && r.startedBy?.sessionId === sessionId)
      .map((r) => ({
        id: r.sourceId,
        queuedAt: r.command!.queuedAt,
        machineId: r.machine.id,
        machineName: r.machine.name,
      }));
    return pairCalls(runCardCalls(bySession, sessionId), own);
  }, [runs, bySession, sessionId]);
  const pairedId = pairs.get(tool.id) ?? knownId;
  const listed = runs?.find((r) => r.sourceId === pairedId) ?? null;

  // Not in the list's first 50 (an old chat): read it on its own, once
  const page = useRunPage(pairedId ? `command:${pairedId}` : null, {
    on: visible && !!pairedId && (!listed || isLive(listed.state)),
    // Listed: once, for its usual time; not listed: it follows on its own
    poll: !listed,
  });
  const run: RunView | null = listed ?? page.data?.run ?? null;
  const live = run ? isLive(run.state) : true;
  // Not to be found: its answer names a run this server doesn't have, or
  // it never answered and no run of it came
  const gone =
    !run &&
    !!list.data &&
    (knownId
      ? page.error instanceof RunPageError && page.error.status === 404
      : Date.now() - ts > FIND_MS);
  // Over and seen, or not to be found: nothing more to ask
  useEffect(() => {
    setAsking(!gone && (!run || live));
  }, [run, live, gone]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!visible || !live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [visible, live]);

  const btn = cn(
    "pill pill-secondary focus-visible:ring-ring whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
    isTouch
      ? "h-[38px] px-3.5 text-[14px]"
      : "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
  );

  // Nothing found (yet): the tool's own line says what is known
  if (!run) return <div ref={box}>{fallback}</div>;

  const facts = run.command;
  const usual = page.data?.usual ?? null;
  const keptFiles = facts?.kept.items.filter(isKeptFileView) ?? [];
  const kept = keptFiles.length;
  const took = durationCell(run, now);
  const stop = async () => {
    const cancel = run.actions.cancel;
    if (!cancel) return;
    const ok = await confirmAction({
      title: "Stop this command?",
      message:
        "It stops now, with everything in its process group. Anything it started apart from that, such as a daemon or a simulator, keeps running. Its output so far is kept.",
      confirmLabel: "Stop it",
      cancelLabel: "Keep it",
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    const why = await act(cancel);
    setBusy(false);
    if (why) toast.error(why);
  };

  return (
    <div
      ref={box}
      role="group"
      aria-label={`Command run: ${run.title}, ${run.where}`}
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
      {live && usual && run.state !== "queued" && (
        <p className="text-muted-foreground text-[length:var(--nx-fs-sm)]">
          {usualText(usual, run.machine.name)}
        </p>
      )}
      {!live && kept > 0 && (
        <p className="text-muted-foreground text-[length:var(--nx-fs-sm)]">
          {`Kept ${kept} ${kept === 1 ? "file" : "files"}`}
        </p>
      )}
      {!live && facts?.kept.state === "done" && !facts.offline && (
        <KeptThumbs
          runId={run.sourceId}
          items={keptFiles}
          on={visible}
          onMore={() => openPage({ kind: "runs", runId: run.id })}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {facts && (
          <button
            type="button"
            aria-expanded={showLog}
            onClick={() => setShowLog(!showLog)}
            className={btn}
          >
            {showLog ? "Hide the log" : "Show the log"}
          </button>
        )}
        <button
          type="button"
          onClick={() => openPage({ kind: "runs", runId: run.id })}
          className={btn}
        >
          Open the run
        </button>
        {live && run.actions.cancel && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void stop()}
            className={cn(btn, "text-nx-bad")}
          >
            {busy ? "Stopping…" : "Stop"}
          </button>
        )}
      </div>
      {showLog && facts && (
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
          touch={isTouch}
          short
          startOpen
        />
      )}
    </div>
  );
}
