"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ChevronLeft,
  CirclePlay,
  Columns3,
  Search,
  SquareTerminal,
  Workflow,
} from "lucide-react";
import { ShimmeringLoader } from "@/components/ui/skeleton";
import { RunsError, useMachineWorkflows, useRuns } from "@/data/runs";
import { useFlag } from "@/hooks/useFlags";
import { useViewport } from "@/hooks/useViewport";
import { reprove } from "@/lib/client/user-fetch";
import { runNav } from "@/lib/nav-actions";
import {
  SOURCE_PLURAL,
  countsLine,
  groupRuns,
  isLive,
} from "@/lib/runs/format";
import { mergeRuns } from "@/lib/runs/machine-workflows";
import type { RunCounts, RunSource, RunView } from "@/lib/runs/types";
import { cn } from "@/lib/utils";
import { setMacPageDetail } from "@/stores/macHost";
import { openSettings } from "@/stores/settingsPage";
import { openPage } from "@/stores/workspacePage";
import { CommandSheet } from "./CommandSheet";
import { CompareSheet } from "./CompareSheet";
import { PipelinesSheet } from "./PipelinesSheet";
import { ResearchSheet } from "./ResearchSheet";
import { NO_FILTER, RunMenus, RunSegments, type RunFilter } from "./RunFilters";
import { RunRow } from "./RunRow";
import { pagePad, useRunsLayout } from "./layout";

const FILTER_KEY = "agentos:runs-filter";
const PAGE = 50;
const MOST = 200;

function savedFilter(): RunFilter {
  try {
    const raw = JSON.parse(sessionStorage.getItem(FILTER_KEY) ?? "null");
    if (raw && typeof raw === "object") return { ...NO_FILTER, ...raw };
  } catch {}
  return NO_FILTER;
}

/** The clock live runs are drawn against: each second while one is going */
export function useRunClock(live: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  return now;
}

/** A plain button for the page's notes and empty states */
export function NoteButton({
  onClick,
  children,
}: {
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="pill pill-secondary nx-desk:h-[30px] nx-desk:text-[length:var(--nx-fs)] h-[38px] px-4 text-[14px]"
    >
      {children}
    </button>
  );
}

function Middle({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
      {children}
    </div>
  );
}

/** Why there's no list: off, not proven, or not reachable */
function Failure({ error, retry }: { error: unknown; retry: () => void }) {
  const status = error instanceof RunsError ? error.status : 0;
  if (status === 404)
    return (
      <Middle>
        <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] text-[15px]">
          Runs are off. Turn them on in Settings, Labs.
        </p>
        <NoteButton onClick={() => openSettings("labs")}>Open Labs</NoteButton>
      </Middle>
    );
  if (status === 403)
    return (
      <Middle>
        <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] text-[15px]">
          AgentOS needs to check it is you.
        </p>
        <NoteButton onClick={() => void reprove().then(retry)}>
          Check
        </NoteButton>
      </Middle>
    );
  return (
    <Middle>
      <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] text-[15px]">
        Could not load runs.
      </p>
      <NoteButton onClick={retry}>Try again</NoteButton>
    </Middle>
  );
}

function Skeleton({ flat }: { flat: boolean }) {
  return (
    <div aria-busy aria-label="Loading runs" className="flex flex-col gap-1.5">
      {Array.from({ length: 6 }, (_, i) => (
        <div
          key={i}
          className={cn(
            "flex items-center gap-3 px-3 py-2.5",
            flat ? "min-h-[44px]" : "bg-card min-h-[56px] rounded-2xl"
          )}
        >
          <ShimmeringLoader
            className="h-[18px] w-[18px] rounded-full"
            delayIndex={i}
          />
          <div className="flex flex-1 flex-col gap-1.5">
            <ShimmeringLoader className="h-3.5 w-2/5" delayIndex={i} />
            <ShimmeringLoader className="h-3 w-1/4" delayIndex={i} />
          </div>
        </div>
      ))}
    </div>
  );
}

const addCounts = (a: RunCounts, b: RunCounts): RunCounts => ({
  all: a.all + b.all,
  running: a.running + b.running,
  failed: a.failed + b.failed,
  waiting: a.waiting + b.waiting,
});

/** Every run, newest first, by project; a run opens its detail here */
export function RunList({
  defaultSession = null,
}: {
  /** The chat in view (on this server): the default code for a command */
  defaultSession?: string | null;
}) {
  const layout = useRunsLayout();
  const { bar, wide, mode } = layout;
  const { isTouch } = useViewport();
  const [filter, setFilterState] = useState<RunFilter>(savedFilter);
  const [limit, setLimit] = useState(PAGE);
  const setFilter = (next: RunFilter) => {
    setFilterState(next);
    setLimit(PAGE);
    try {
      sessionStorage.setItem(FILTER_KEY, JSON.stringify(next));
    } catch {}
  };
  const query = {
    state: filter.state,
    sources: filter.source ? [filter.source] : null,
    machine: filter.machine,
    limit,
  };
  const { data, error, isPending, isError, refetch, isPlaceholderData } =
    useRuns(query);
  // Linked machines' workflows, read by this page through its own relay
  const machine = useMachineWorkflows(query);
  const runs = useMemo(
    () => mergeRuns(data?.runs ?? [], machine.runs, !!data?.next),
    [data, machine.runs]
  );
  const now = useRunClock(runs.some((r) => isLive(r.state)));
  const counts = data?.counts ? addCounts(data.counts, machine.counts) : null;
  const summary = counts ? countsLine(counts) : "";

  // The Mac window's toolbar says the same under its title
  useEffect(() => {
    setMacPageDetail(summary || null);
    return () => setMacPageDetail(null);
  }, [summary]);

  // Every machine the runs have named this visit, so the menu stays put
  const [seen, setSeen] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    const add = runs
      .map((r) => r.machine)
      .filter((m) => !seen.some((s) => s.id === m.id));
    if (add.length)
      setSeen((prev) => [
        ...prev,
        ...add.filter((m, i) => add.findIndex((x) => x.id === m.id) === i),
      ]);
  }, [runs, seen]);

  const filtered =
    filter.state !== "all" || !!filter.source || !!filter.machine;
  const groups = groupRuns(runs, filter.state === "all");
  const failedSources = data
    ? (Object.entries(data.sources) as [RunSource, string][])
        .filter(([, s]) => s === "error")
        .map(([s]) => SOURCE_PLURAL[s].toLowerCase())
    : [];
  const open = (run: RunView) => openPage({ kind: "runs", runId: run.id });
  // Run a command: only where the switch is on somewhere (lib/commands)
  const [sheet, setSheet] = useState(false);
  const canCommand = (data?.commands?.targetsOn ?? 0) > 0;
  // "Commands" is a kind to filter by once one can run, or one is listed
  // "Plans" only while Coordinator chats are on (the source isn't off)
  const hiddenKinds: RunSource[] = [
    ...(canCommand || runs.some((r) => r.source === "command")
      ? []
      : (["command"] as const)),
    ...(data?.sources.plan === "ok" ? [] : (["plan"] as const)),
    // "Automations" only while Labs' Automations is on
    ...(data?.sources.automation === "ok" ? [] : (["automation"] as const)),
  ];
  const commandButton = canCommand && (
    <button
      type="button"
      onClick={() => setSheet(true)}
      aria-label="Run a command"
      title="Run a command"
      className={cn(
        "pill pill-secondary flex flex-none items-center gap-1.5 whitespace-nowrap",
        bar
          ? // Where the bar is short, its words give way to the filters
            "h-[var(--nx-btn-sm)] px-2 text-[length:var(--nx-fs-sm)] min-[1200px]:px-3"
          : "h-[44px] px-4 text-[15px]"
      )}
    >
      <SquareTerminal aria-hidden className="h-4 w-4 flex-none" />
      <span className={cn(bar && "hidden min-[1200px]:inline")}>
        Run a command
      </span>
    </button>
  );
  // Saved pipelines (Labs' Pipelines, needs Runs): nothing of it with the flag off
  const pipelinesOn = useFlag("pipelines");
  const [pipelinesSheet, setPipelinesSheet] = useState(false);
  if (!pipelinesOn) hiddenKinds.push("pipeline");
  const pipelinesButton = pipelinesOn && (
    <button
      type="button"
      onClick={() => setPipelinesSheet(true)}
      aria-label="Pipelines"
      title="Pipelines"
      className={cn(
        "pill pill-secondary flex flex-none items-center gap-1.5 whitespace-nowrap",
        bar
          ? "h-[var(--nx-btn-sm)] px-2 text-[length:var(--nx-fs-sm)] min-[1200px]:px-3"
          : "h-[44px] px-4 text-[15px]"
      )}
    >
      <Workflow aria-hidden className="h-4 w-4 flex-none" />
      <span className={cn(bar && "hidden min-[1200px]:inline")}>Pipelines</span>
    </button>
  );
  const pipelinesSheetView = pipelinesOn && (
    <PipelinesSheet
      open={pipelinesSheet}
      onClose={() => setPipelinesSheet(false)}
      at={null}
      defaultSession={defaultSession}
    />
  );
  // Labs' Research: the owner asks, a chat here writes a report
  const researchOn = useFlag("research");
  const [researchSheet, setResearchSheet] = useState(false);
  if (!researchOn) hiddenKinds.push("research");
  const researchButton = researchOn && (
    <button
      type="button"
      onClick={() => setResearchSheet(true)}
      aria-label="Research"
      title="Research"
      className={cn(
        "pill pill-secondary flex flex-none items-center gap-1.5 whitespace-nowrap",
        bar
          ? "h-[var(--nx-btn-sm)] px-2 text-[length:var(--nx-fs-sm)] min-[1200px]:px-3"
          : "h-[44px] px-4 text-[15px]"
      )}
    >
      <Search aria-hidden className="h-4 w-4 flex-none" />
      <span className={cn(bar && "hidden min-[1200px]:inline")}>Research</span>
    </button>
  );
  const researchSheetView = researchOn && (
    <ResearchSheet
      open={researchSheet}
      onClose={() => setResearchSheet(false)}
    />
  );
  // Labs' Compare models: one prompt, several models, names hidden
  const compareOn = useFlag("compare");
  const [compareSheet, setCompareSheet] = useState(false);
  if (!compareOn) hiddenKinds.push("compare");
  const compareButton = compareOn && (
    <button
      type="button"
      onClick={() => setCompareSheet(true)}
      aria-label="Compare models"
      title="Compare models"
      className={cn(
        "pill pill-secondary flex flex-none items-center gap-1.5 whitespace-nowrap",
        bar
          ? // The longest words: the last to show as the bar grows
            "h-[var(--nx-btn-sm)] px-2 text-[length:var(--nx-fs-sm)] min-[1400px]:px-3"
          : "h-[44px] px-4 text-[15px]"
      )}
    >
      <Columns3 aria-hidden className="h-4 w-4 flex-none" />
      <span className={cn(bar && "hidden min-[1400px]:inline")}>
        Compare models
      </span>
    </button>
  );
  const compareSheetView = compareOn && (
    <CompareSheet open={compareSheet} onClose={() => setCompareSheet(false)} />
  );
  const commandSheet = canCommand && (
    <CommandSheet
      open={sheet}
      onClose={() => setSheet(false)}
      defaultSession={defaultSession}
    />
  );

  const segments = (
    <RunSegments
      value={filter.state}
      counts={counts}
      onChange={(state) => setFilter({ ...filter, state })}
      compact={bar}
      short={!wide}
    />
  );
  const menus = (
    <RunMenus
      filter={filter}
      machines={seen}
      onChange={setFilter}
      compact={bar}
      touch={isTouch || !wide}
      hidden={hiddenKinds}
    />
  );

  let body: React.ReactNode;
  if (isPending) body = <Skeleton flat={bar} />;
  else if (!data) body = <Failure error={error} retry={() => void refetch()} />;
  else if (runs.length === 0)
    body = filtered ? (
      <Middle>
        <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] text-[15px]">
          No runs match.
        </p>
        <NoteButton onClick={() => setFilter(NO_FILTER)}>Show all</NoteButton>
      </Middle>
    ) : (
      <Middle>
        <span className="bg-foreground/[0.06] text-muted-foreground grid h-12 w-12 place-items-center rounded-full">
          <CirclePlay aria-hidden className="h-6 w-6" />
        </span>
        <p className="nx-desk:text-[14px] text-[17px] font-semibold">
          No runs yet
        </p>
        <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] max-w-[420px] text-[14px] leading-relaxed">
          A run is work AgentOS started for you: a job a chat sent to another
          machine, a project script, a workflow or a background agent. Start one
          from a chat or a project&apos;s scripts.
        </p>
      </Middle>
    );
  else
    body = (
      <div data-nx-runs className="@container flex flex-col">
        {groups.map((g) => (
          <section
            key={g.live ?? g.id ?? "none"}
            aria-label={g.name}
            className="flex flex-col"
          >
            <h2 className="text-muted-foreground nx-desk:px-2.5 nx-desk:text-[length:var(--nx-fs-xs)] flex items-center gap-2 px-1 pt-3 pb-1.5 text-[13px] font-semibold">
              <span className="min-w-0 truncate">{g.name}</span>
              <span className="flex-none font-normal tabular-nums">
                {g.runs.length}
              </span>
            </h2>
            <ul className={cn("flex flex-col", bar ? "gap-px" : "gap-1.5")}>
              {g.runs.map((run) => (
                <li key={run.id} className="min-w-0">
                  <RunRow
                    run={run}
                    now={now}
                    wide={wide}
                    flat={bar}
                    project={g.live ? run.project?.name : undefined}
                    onOpen={open}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
        {data.next && limit < MOST && (
          <div className="flex justify-center py-4">
            <NoteButton
              onClick={() => setLimit((n) => Math.min(MOST, n + PAGE))}
            >
              {/* Only while the bigger page is on its way, not on each refresh */}
              {isPlaceholderData ? "Loading…" : "Load more"}
            </NoteButton>
          </div>
        )}
      </div>
    );

  const notes = data && (
    <>
      {isError && (
        <div className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] flex flex-none items-center gap-3 text-[13px]">
          <span>Not up to date. Could not load runs.</span>
          <button
            type="button"
            onClick={() => void refetch()}
            className="text-foreground nx-desk:min-h-0 min-h-[38px] font-medium underline-offset-2 hover:underline"
          >
            Try again
          </button>
        </div>
      )}
      {failedSources.length > 0 && (
        <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] flex-none text-[13px]">
          Some runs could not be read ({failedSources.join(", ")}).
        </p>
      )}
      {machine.notes.map((n) => (
        <p
          key={n.machineId}
          data-machine-note={n.machineId}
          className="text-muted-foreground nx-desk:px-2.5 nx-desk:text-[length:var(--nx-fs-sm)] flex-none px-1 text-[13px] [overflow-wrap:anywhere]"
        >
          {n.text}
        </p>
      ))}
    </>
  );

  if (bar)
    return (
      <div data-runs-page className="flex min-h-0 flex-1 flex-col">
        <header className="border-border flex h-[var(--nx-topbar)] flex-none items-center gap-2.5 overflow-hidden border-b px-3.5">
          <h1 className="flex-none text-[0.875rem] font-semibold">Runs</h1>
          <div className="ml-1.5 min-w-0 overflow-x-auto">{segments}</div>
          <span className="min-w-0 flex-1" />
          {menus}
          {commandButton}
          {pipelinesButton}
          {researchButton}
          {compareButton}
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-2 pt-1 pb-6">
          {notes}
          {body}
        </div>
        {commandSheet}
        {pipelinesSheetView}
        {researchSheetView}
        {compareSheetView}
      </div>
    );

  // The narrow header's buttons, in one row under the title
  const narrowButtons = [
    commandButton,
    pipelinesButton,
    researchButton,
    compareButton,
  ].filter(Boolean);

  return (
    <div
      data-runs-page
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto overscroll-contain pb-[calc(1.5rem+env(safe-area-inset-bottom))]",
        pagePad(mode)
      )}
    >
      {layout.listBack && (
        <button
          type="button"
          onClick={() => runNav("back")}
          aria-label="Back"
          className="text-muted-foreground active:bg-accent -mb-2 -ml-2 flex h-[44px] w-[44px] flex-none items-center justify-center rounded-full"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
      )}
      <header className="flex min-w-0 flex-none flex-col gap-3">
        <div className="flex min-w-0 items-end gap-3">
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="t-large">Runs</h1>
            <p className="text-muted-foreground min-h-[20px] truncate text-[14px]">
              {summary}
            </p>
          </div>
          {wide && (
            // Wrapping, so four buttons never push past a narrow window,
            // and never taking the title's room
            <div className="flex max-w-[65%] min-w-0 flex-wrap justify-end gap-2">
              {commandButton}
              {pipelinesButton}
              {researchButton}
              {compareButton}
            </div>
          )}
          {!wide && <div className="flex flex-none pb-0.5">{menus}</div>}
        </div>
        {!wide && narrowButtons.length === 1 && (
          <div className="flex min-w-0 [&>button]:w-full min-[440px]:[&>button]:w-auto">
            {narrowButtons}
          </div>
        )}
        {!wide && narrowButtons.length > 1 && (
          <div className="flex min-w-0 flex-wrap gap-2 [&>button]:max-w-full [&>button]:flex-auto [&>button]:justify-center min-[440px]:[&>button]:flex-none">
            {commandButton}
            {pipelinesButton}
            {researchButton}
            {compareButton}
          </div>
        )}
        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
            <div className="w-max">{segments}</div>
          </div>
          {wide && menus}
        </div>
      </header>
      {notes}
      {body}
      {commandSheet}
      {pipelinesSheetView}
      {researchSheetView}
      {compareSheetView}
    </div>
  );
}
