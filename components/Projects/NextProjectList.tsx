"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSnapshot } from "valtio";
import {
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  FolderPlus,
  GitPullRequest,
  Laptop,
  Pin,
  PinOff,
  Plus,
  Server,
} from "lucide-react";
import { FolderPicker } from "@/components/FolderPicker";
import { openOnMachine } from "@/components/Machines/useOtherMachinesNow";
import type { PageProps } from "@/components/WorkspacePage/pages";
import { ActionSheet, type SheetAction } from "@/components/ui/action-sheet";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSessionListMutations } from "@/components/SessionList/hooks/useSessionListMutations";
import type { SessionStatus } from "@/components/views/types";
import {
  otherTargets,
  useHereName,
  useMachineSources,
  useMachines,
  useTabMachineId,
} from "@/data/machines";
import { useCreateProject, useUpdateProjectPlacement } from "@/data/projects";
import { usePulls } from "@/data/pulls";
import { useRuns } from "@/data/runs";
import { useIsNative } from "@/hooks/useIsNative";
import { useLayoutMode, type LayoutMode } from "@/hooks/useLayoutMode";
import { useLongPress } from "@/hooks/useLongPress";
import { useNeedsYou } from "@/hooks/useNeedsYou";
import { useViewport } from "@/hooks/useViewport";
import type { Session } from "@/lib/db";
import type { MachineTag } from "@/lib/machine-now";
import { registerNavHandlers, runNav } from "@/lib/nav-actions";
import { nativeCaps } from "@/lib/native-bridge";
import { withoutPaused } from "@/lib/paused";
import type { ProjectWithDevServers } from "@/lib/projects";
import {
  NO_SESSIONS,
  filterProjectRows,
  latestRunByProject,
  projectFilters,
  pullsByProject,
  sessionCounts,
  sessionsLine,
  type ProjectFilter,
  type RowMachine,
  type SessionCounts,
} from "@/lib/projects-view";
import { runStateWord, whenText } from "@/lib/runs/format";
import type { RunState, RunView } from "@/lib/runs/types";
import { serverNameOr } from "@/lib/server-name";
import { cn } from "@/lib/utils";
import { openNew } from "@/stores/newSurface";
import { placesStore } from "@/stores/places";
import { openProjectSettings } from "@/stores/projectSettings";
import {
  closePage,
  openPage,
  workspacePageStore,
} from "@/stores/workspacePage";
import { NewProjectDialog } from "./NewProjectDialog";
import {
  ProjectActionItems,
  projectActionGroups,
  type ProjectActionHandlers,
} from "./projectActions";

/** The page padding per posture, as the Projects list had it */
const PAD: Record<LayoutMode, string> = {
  phone: "px-4 pt-[15px]",
  "duo-closed": "pt-[18px] pr-2 pl-5",
  tabletop: "px-4 pt-4",
  "duo-open": "pt-5 pr-5 pl-6",
  book: "pt-5 pr-5 pl-6",
  desktop: "pt-3.5 pr-5 pl-5",
};

function home(dir: string): string {
  return dir.replace(/^\/config(?=\/|$)/, "~");
}

/** A run's state as a chip: the word on its state's tint */
const RUN_TINT: Record<RunState, string> = {
  passed: "bg-nx-ok-bg text-nx-ok",
  failed: "bg-nx-bad-bg text-nx-bad",
  running: "bg-nx-run-bg text-nx-run",
  waiting: "bg-nx-warn-bg text-nx-warn",
  queued: "bg-nx-b3 text-nx-t2",
  cancelled: "bg-nx-b3 text-nx-t2",
};

export function RunChip({ state }: { state: RunState }) {
  return (
    <span
      className={cn(
        "nx-desk:h-[22px] nx-desk:text-[12px] inline-flex h-6 flex-none items-center rounded-full px-2 text-[13px] font-medium whitespace-nowrap",
        RUN_TINT[state]
      )}
    >
      {runStateWord(state)}
    </span>
  );
}

/** Where a project runs: the machine's glyph and name on a grey chip */
export function MachineNameChip({
  name,
  server,
  className,
}: {
  name: string;
  server: boolean;
  className?: string;
}) {
  const Glyph = server ? Server : Laptop;
  return (
    <span
      className={cn(
        "bg-nx-b3 text-nx-t2 nx-desk:h-[22px] nx-desk:text-[12px] inline-flex h-6 max-w-full min-w-0 flex-none items-center gap-1 rounded-full px-2 text-[13px] font-medium",
        className
      )}
    >
      <Glyph aria-hidden className="h-3.5 w-3.5 flex-none" />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** What the tab's own machine is called, standing alone as a label */
export function useHereLabel(): string {
  const id = useTabMachineId();
  const here = useHereName();
  const { data } = useMachines();
  return id
    ? (here ?? "Another machine")
    : serverNameOr(data?.serverName, "This server");
}

/** One row of the list: a project here or on another machine */
export interface ProjectListRow {
  key: string;
  id: string;
  name: string;
  dir: string;
  machine: RowMachine & { server: boolean };
  /** Another machine's project opens there */
  tag: MachineTag | null;
  counts: SessionCounts;
  run: RunView | null;
  /** Open pull requests; null where they aren't read */
  pulls: number | null;
  /** This machine's own project, for its actions */
  project: ProjectWithDevServers | null;
}

/**
 * Every project here and on the other online machines, with its open
 * sessions, its latest run (Labs' Runs) and open pull requests (Labs' Pull
 * requests). The runs and pull requests come from the lists their own pages
 * read; nothing is asked of them while their flags are off
 */
function useProjectRows(
  sessions: Session[],
  projects: ProjectWithDevServers[],
  statuses: Record<string, SessionStatus>
) {
  const hereName = useHereLabel();
  const tabId = useTabMachineId();
  const active = useMemo(() => withoutPaused(sessions), [sessions]);
  const { waiting } = useNeedsYou(active, statuses);
  const waitingIds = useMemo(
    () => new Set(waiting.map((s) => s.id)),
    [waiting]
  );
  const { data: machines } = useMachines();
  const tags = useMemo(() => otherTargets(machines, tabId), [machines, tabId]);
  const sources = useMachineSources(tags);
  const { runs: runsOn, pullRequests: pullsOn } = useSnapshot(placesStore);
  const runsQuery = useRuns({ limit: 50 }, runsOn);
  const pullsQuery = usePulls();

  return useMemo(() => {
    const latest = latestRunByProject(runsQuery.data?.runs ?? []);
    const pulls =
      pullsOn && pullsQuery.data?.state === "ok"
        ? pullsByProject(pullsQuery.data.repos, pullsQuery.data.pulls)
        : null;
    const counts = sessionCounts(active, statuses, waitingIds);
    const rows: ProjectListRow[] = [];
    const ordered = [...projects].sort(
      (a, b) =>
        Number(!!b.pinned) - Number(!!a.pinned) || a.sort_order - b.sort_order
    );
    for (const p of ordered) {
      const c = counts[p.id] ?? NO_SESSIONS;
      // Uncategorized only while something is open in it
      if (p.is_uncategorized && !c.open) continue;
      rows.push({
        key: p.id,
        id: p.id,
        name: p.name,
        dir: p.working_directory,
        machine: { target: null, name: hereName, server: !tabId },
        tag: null,
        counts: c,
        run: latest.get(p.id) ?? null,
        pulls: pulls ? (pulls.get(p.id)?.length ?? 0) : null,
        project: p,
      });
    }
    for (const source of sources) {
      const there = sessionCounts(
        withoutPaused(source.sessions),
        source.statuses,
        new Set(
          source.sessions
            .filter((s) => source.statuses[s.id]?.status === "waiting")
            .map((s) => s.id)
        )
      );
      for (const p of source.projects) {
        if (p.is_uncategorized) continue;
        rows.push({
          key: `${source.tag.target}:${p.id}`,
          id: p.id,
          name: p.name,
          dir: (p as { working_directory?: string }).working_directory ?? "",
          machine: {
            target: source.tag.target,
            name: source.tag.name,
            server: source.tag.kind === "server",
          },
          tag: source.tag,
          counts: there[p.id] ?? NO_SESSIONS,
          run: latest.get(p.id) ?? null,
          pulls: pulls ? (pulls.get(p.id)?.length ?? 0) : null,
          project: null,
        });
      }
    }
    return { rows, runsShown: runsOn, pullsShown: !!pulls };
  }, [
    projects,
    active,
    statuses,
    waitingIds,
    sources,
    hereName,
    tabId,
    runsOn,
    runsQuery.data,
    pullsOn,
    pullsQuery.data,
  ]);
}

interface NextProjectListProps {
  sessions: Session[];
  projects: ProjectWithDevServers[];
  sessionStatuses: Record<string, SessionStatus>;
  onNewSession: (projectId: string) => void;
  onOpenTerminal: (projectId: string) => void;
  onStartDevServer: (projectId: string) => void;
  /** A workspace page beside the desktop's sidebar, not the home's tab */
  page?: boolean;
}

/** Labs' New look on the desktop: the list as a page beside the sidebar */
export function ProjectsPage({ view }: PageProps<"projects">) {
  return (
    <NextProjectList
      sessions={view.sessions}
      projects={view.projects}
      sessionStatuses={view.sessionStatuses}
      onNewSession={view.handleNewSessionInProject}
      onOpenTerminal={view.handleOpenTerminal}
      onStartDevServer={view.handleStartDevServer}
      page
    />
  );
}

/**
 * Projects in the new look (Labs' New look): one row per project, here and
 * on the other machines, with where it runs, its open sessions, its latest
 * run and its open pull requests. All, With sessions or one machine. A row
 * opens the project's page; a hold or right-click its actions, Pin among
 * them. A table on the desktop, stacked rows on touch
 */
export function NextProjectList({
  sessions,
  projects,
  sessionStatuses,
  onNewSession,
  onOpenTerminal,
  onStartDevServer,
  page = false,
}: NextProjectListProps) {
  const mode = useLayoutMode();
  const native = useIsNative();
  const { isTouch } = useViewport();
  const desk = mode === "desktop" && !isTouch && !native;
  const { rows, runsShown, pullsShown } = useProjectRows(
    sessions,
    projects,
    sessionStatuses
  );
  const [filter, setFilter] = useState<ProjectFilter>("all");
  const filters = projectFilters(rows);
  const current = filters.some((f) => f.id === filter) ? filter : "all";
  const shown = filterProjectRows(rows, current);

  const { page: open } = useSnapshot(workspacePageStore);
  const selectedId =
    open?.kind === "project" || open?.kind === "projectSettings"
      ? open.projectId
      : undefined;

  const [showNewProject, setShowNewProject] = useState(false);
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const createProject = useCreateProject();
  const placement = useUpdateProjectPlacement();
  const mutations = useSessionListMutations({ onSelectSession: () => {} });
  const [sheet, setSheet] = useState<{ id: string; open: boolean } | null>(
    null
  );

  // The column's +, while this list shows
  useEffect(
    () =>
      registerNavHandlers({
        openNewProject: () => setShowNewProject(true),
      }),
    []
  );

  const count = rows.length;
  const openCount = rows.reduce((n, r) => n + r.counts.open, 0);
  const summary = `${count} project${count === 1 ? "" : "s"} · ${openCount} session${openCount === 1 ? "" : "s"} open`;

  const openRow = (row: ProjectListRow) => {
    if (row.tag) return openOnMachine(row.tag, { project: row.id });
    if (selectedId !== row.id) openPage({ kind: "project", projectId: row.id });
  };

  /** Its actions; the sheet also renames (a menu has no room to type) */
  const groupsFor = (
    project: ProjectWithDevServers,
    sheet = false
  ): SheetAction[][] => {
    const own = !project.is_uncategorized;
    const handlers: ProjectActionHandlers = {
      onNewSession: () => onNewSession(project.id),
      onNewBackgroundAgent: own
        ? () => openNew({ projectId: project.id, runAs: "background" })
        : undefined,
      onOpenTerminal: () => onOpenTerminal(project.id),
      onEdit: own ? () => openProjectSettings(project.id) : undefined,
      onStartDevServer: own ? () => onStartDevServer(project.id) : undefined,
      onDelete: own
        ? () => {
            if (selectedId === project.id) closePage();
            mutations.handleDeleteProject(project.id);
          }
        : undefined,
      onRename:
        own && sheet
          ? (name) => {
              if (name && name !== project.name)
                mutations.handleRenameProject(project.id, name);
            }
          : undefined,
    };
    const base = projectActionGroups(project, handlers);
    if (!own) return base;
    const pin: SheetAction[] = [pinAction(project, placement.mutate)];
    // Delete stays last, on its own
    return [...base.slice(0, -1), pin, ...base.slice(-1)];
  };

  // The column (or the iOS app's own) holds Back and +; the phone's tab bar,
  // the desktop and the iOS app before it takes the column don't
  const appBar = native && !nativeCaps().column;
  const ownButtons = page || appBar || mode === "phone" || mode === "desktop";

  const addMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {page ? (
          <button
            type="button"
            className="bg-primary text-primary-foreground inline-flex h-[var(--nx-btn-sm)] flex-none items-center gap-1.5 rounded-full px-3 text-[length:var(--nx-fs-sm)] font-medium hover:opacity-90"
          >
            <Plus aria-hidden className="h-3.5 w-3.5" strokeWidth={2.4} />
            New project
          </button>
        ) : (
          <button
            type="button"
            aria-label="Add project"
            className="text-muted-foreground active:bg-accent hover:bg-accent grid size-[44px] flex-none place-items-center rounded-full"
          >
            <Plus className="h-5 w-5" />
          </button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => setShowNewProject(true)}>
          <FolderPlus className="mr-2 h-3 w-3" />
          New project
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setShowFolderPicker(true)}>
          <FolderOpen className="mr-2 h-3 w-3" />
          Open a folder
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const segments = filters.length > 0 && (
    <Segments
      choices={filters}
      value={current}
      onChange={setFilter}
      compact={desk}
    />
  );

  const sheetProject = projects.find((p) => p.id === sheet?.id);

  const list = desk ? (
    <DeskTable
      rows={shown}
      runs={runsShown}
      pulls={pullsShown}
      selectedId={selectedId}
      onOpen={openRow}
      menuFor={groupsFor}
    />
  ) : (
    <div className="flex min-w-0 flex-col" data-nx="projects-list">
      {shown.map((row) => (
        <TouchRow
          key={row.key}
          row={row}
          runs={runsShown}
          selected={!row.tag && row.id === selectedId}
          onOpen={() => openRow(row)}
          onHold={
            row.project ? () => setSheet({ id: row.id, open: true }) : undefined
          }
        />
      ))}
    </div>
  );

  const empty = rows.length === 0 && (
    <div className="flex flex-col items-center justify-center gap-3 px-4 py-12 text-center">
      <FolderPlus aria-hidden className="text-nx-t3 h-10 w-10" />
      <p className="text-nx-t3 text-[length:var(--nx-fs-sm)]">
        A project is a folder of code on one machine. Its sessions, runs, pull
        requests, pipelines and instructions live together on its page.
      </p>
      <button
        type="button"
        onClick={() => setShowNewProject(true)}
        className="pill pill-primary active:opacity-80"
      >
        <Plus className="h-4 w-4" />
        New project
      </button>
    </div>
  );

  const dialogs = (
    <>
      {sheetProject && (
        <ActionSheet
          open={!!sheet?.open}
          onOpenChange={(o) => {
            if (!o) setSheet((s) => s && { ...s, open: false });
          }}
          title={sheetProject.name}
          description={home(sheetProject.working_directory)}
          groups={groupsFor(sheetProject, true)}
        />
      )}
      <NewProjectDialog
        open={showNewProject}
        onClose={() => setShowNewProject(false)}
        onCreated={() => setShowNewProject(false)}
      />
      {showFolderPicker && (
        <FolderPicker
          initialPath="~"
          onClose={() => setShowFolderPicker(false)}
          onSelect={(path) => {
            // Named after its folder
            const parts = path.split("/").filter(Boolean);
            const name = parts[parts.length - 1] || "project";
            createProject.mutate(
              {
                name,
                workingDirectory: path,
                agentType: "claude",
                defaultModel: "sonnet",
                devServers: [],
              },
              {
                onSuccess: () => setShowFolderPicker(false),
                onError: (err) => {
                  console.error("Failed to create project:", err);
                  setShowFolderPicker(false);
                },
              }
            );
          }}
        />
      )}
    </>
  );

  if (desk && page)
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="border-nx-ln flex h-[var(--nx-topbar)] flex-none items-center gap-2.5 overflow-hidden border-b px-3.5">
          <h1 className="flex-none text-[0.875rem] font-semibold">Projects</h1>
          <span className="text-nx-t3 flex-none text-[length:var(--nx-fs-sm)] tabular-nums">
            {count}
          </span>
          <span className="min-w-0 flex-1" />
          <div className="min-w-0 overflow-x-auto [scrollbar-width:none]">
            {segments}
          </div>
          {addMenu}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pt-1 pb-6">
          {empty || list}
          {rows.length > 0 && (
            <p className="text-nx-t3 px-2.5 pt-4 text-[length:var(--nx-fs-sm)]">
              A project is a folder of code on one machine. Its sessions, runs,
              pull requests, pipelines and instructions live together on its
              page.
            </p>
          )}
        </div>
        {dialogs}
      </div>
    );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {/* --home-pad-b: on a phone the list scrolls on under the tab bar */}
      <div
        className={cn(
          "min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain",
          page
            ? "pb-[max(1.5rem,var(--pane-inset-bottom,env(safe-area-inset-bottom)))]"
            : "pb-[calc(1.5rem+var(--home-pad-b,0px))]",
          PAD[mode]
        )}
      >
        <div className="flex min-w-0 flex-col gap-3">
          <header className="flex min-w-0 items-end gap-2">
            {appBar && (
              <button
                type="button"
                onClick={() => runNav("back")}
                aria-label="Back to Now"
                className="text-muted-foreground active:bg-accent -ml-3 grid size-[44px] flex-none place-items-center rounded-full"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            )}
            <div className="flex min-w-0 flex-1 flex-col">
              <h1 className="t-large">Projects</h1>
              <p className="text-nx-t3 truncate text-[14px]">{summary}</p>
            </div>
            {ownButtons && <div className="-mr-2 flex-none">{addMenu}</div>}
          </header>
          {rows.length > 0 && (
            // Scrolls sideways rather than wrapping or cutting a label
            <div className="-mx-1 min-w-0 overflow-x-auto px-1 [scrollbar-width:none]">
              <div className="w-max">{segments}</div>
            </div>
          )}
          {empty || list}
        </div>
      </div>
      {dialogs}
    </div>
  );
}

/** Pin or Unpin, for a project's menus */
export function pinAction(
  project: ProjectWithDevServers,
  mutate: ReturnType<typeof useUpdateProjectPlacement>["mutate"]
): SheetAction {
  return {
    label: project.pinned ? "Unpin" : "Pin",
    icon: project.pinned ? PinOff : Pin,
    onSelect: () =>
      mutate({ projectId: project.id, placement: { pinned: !project.pinned } }),
  };
}

function Segments({
  choices,
  value,
  onChange,
  compact,
}: {
  choices: { id: ProjectFilter; label: string }[];
  value: ProjectFilter;
  onChange: (id: ProjectFilter) => void;
  compact: boolean;
}) {
  return (
    <div
      role="group"
      aria-label="Show"
      className="bg-nx-b2 inline-flex flex-none gap-0.5 rounded-full p-[3px]"
    >
      {choices.map((c) => (
        <button
          key={c.id}
          type="button"
          aria-pressed={c.id === value}
          onClick={() => onChange(c.id)}
          className={cn(
            "flex-none rounded-full font-medium whitespace-nowrap",
            compact
              ? "h-[26px] px-3 text-[length:var(--nx-fs-sm)]"
              : "h-9 px-3.5 text-[14px]",
            c.id === value
              ? "bg-nx-b4 text-foreground"
              : "text-nx-t2 hover:text-foreground"
          )}
        >
          {c.label}
        </button>
      ))}
    </div>
  );
}

/** A dot for the sessions line: turning blue while one works, amber waiting */
function SessionsDot({ counts }: { counts: SessionCounts }) {
  if (counts.needs)
    return (
      <span aria-hidden className="bg-nx-warn h-2 w-2 flex-none rounded-full" />
    );
  if (counts.working)
    return (
      <span
        aria-hidden
        className="border-nx-run-bg border-t-nx-run inline-block h-2.5 w-2.5 flex-none rounded-full border-[1.5px] motion-safe:animate-spin"
      />
    );
  return (
    <span
      aria-hidden
      className="bg-nx-t3 h-2 w-2 flex-none rounded-full opacity-60"
    />
  );
}

function rowLabel(row: ProjectListRow, runs: boolean): string {
  const parts = [row.name, sessionsLine(row.counts), `on ${row.machine.name}`];
  if (runs && row.run)
    parts.push(`latest run ${runStateWord(row.run.state).toLowerCase()}`);
  if (row.pulls) parts.push(`${row.pulls} open pull requests`);
  return parts.join(", ");
}

/** A touch row: name, then sessions and machine, the run's chip, a chevron */
function TouchRow({
  row,
  runs,
  selected,
  onOpen,
  onHold,
}: {
  row: ProjectListRow;
  runs: boolean;
  selected: boolean;
  onOpen: () => void;
  onHold?: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useLongPress(ref, onHold);
  return (
    <button
      ref={ref}
      type="button"
      onClick={onOpen}
      aria-current={selected || undefined}
      aria-label={rowLabel(row, runs)}
      className={cn(
        "flex min-h-[56px] w-full min-w-0 items-center gap-3 rounded-[var(--nx-row-radius)] px-3 py-2 text-left select-none [-webkit-touch-callout:none]",
        "active:bg-nx-b3 data-[held]:bg-nx-b3",
        selected && "bg-nx-b3"
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[16px] font-semibold">{row.name}</span>
        <span className="text-nx-t3 flex min-w-0 items-center gap-1.5 text-[14px]">
          <SessionsDot counts={row.counts} />
          <span className="truncate">
            {sessionsLine(row.counts)} · {row.machine.name}
          </span>
        </span>
      </span>
      {runs && row.run && <RunChip state={row.run.state} />}
      <ChevronRight aria-hidden className="text-nx-t3 h-4 w-4 flex-none" />
    </button>
  );
}

/** The desktop's table: a header row over one grid row per project */
function DeskTable({
  rows,
  runs,
  pulls,
  selectedId,
  onOpen,
  menuFor,
}: {
  rows: ProjectListRow[];
  runs: boolean;
  pulls: boolean;
  selectedId: string | undefined;
  onOpen: (row: ProjectListRow) => void;
  menuFor: (project: ProjectWithDevServers) => SheetAction[][];
}) {
  const now = Date.now();
  const columns = [
    "minmax(0,2.2fr)",
    "minmax(0,130px)",
    "minmax(0,1.3fr)",
    ...(runs ? ["minmax(0,1.6fr)"] : []),
    ...(pulls ? ["minmax(0,90px)"] : []),
    "16px",
  ].join(" ");
  const head = (label: string) => <span className="truncate">{label}</span>;
  const cells = (row: ProjectListRow): ReactNode => (
    <>
      <span className="flex min-w-0 flex-col">
        <span className="text-foreground truncate font-semibold">
          {row.name}
        </span>
        <span className="text-nx-t3 truncate text-[length:var(--nx-fs-sm)]">
          {home(row.dir)}
        </span>
      </span>
      <span className="flex min-w-0">
        <MachineNameChip name={row.machine.name} server={row.machine.server} />
      </span>
      <span className="text-nx-t2 flex min-w-0 items-center gap-1.5 text-[length:var(--nx-fs-sm)]">
        <SessionsDot counts={row.counts} />
        <span className="truncate">{sessionsLine(row.counts)}</span>
      </span>
      {runs && (
        <span className="text-nx-t2 flex min-w-0 items-center gap-1.5 text-[length:var(--nx-fs-sm)]">
          {row.run ? (
            <>
              <RunChip state={row.run.state} />
              <span className="truncate">
                {row.run.title} · {whenText(row.run.startedAt, now)}
              </span>
            </>
          ) : (
            <span className="text-nx-t3 truncate">No runs yet</span>
          )}
        </span>
      )}
      {pulls && (
        <span className="text-nx-t2 flex min-w-0 items-center gap-1.5 text-[length:var(--nx-fs-sm)]">
          {row.pulls ? (
            <>
              <GitPullRequest aria-hidden className="h-3.5 w-3.5 flex-none" />
              <span className="truncate">{row.pulls} open</span>
            </>
          ) : null}
        </span>
      )}
      <ChevronRight aria-hidden className="text-nx-t3 h-3.5 w-3.5" />
    </>
  );
  return (
    <div className="flex min-w-0 flex-col" data-nx="projects-table">
      {/* The column names; each row's own name says it all to a reader */}
      <div
        aria-hidden
        className="text-nx-t3 grid items-center gap-3 px-2.5 pt-2 pb-1.5 text-[length:var(--nx-fs-xs)] font-semibold"
        style={{ gridTemplateColumns: columns }}
      >
        {head("Project")}
        {head("Runs on")}
        {head("Sessions")}
        {runs && head("Latest run")}
        {pulls && head("Pull requests")}
        <span />
      </div>
      <div className="flex min-w-0 flex-col gap-px">
        {rows.map((row) => {
          const selected = !row.tag && row.id === selectedId;
          const button = (
            <button
              type="button"
              onClick={() => onOpen(row)}
              aria-current={selected || undefined}
              aria-label={rowLabel(row, runs)}
              className={cn(
                "hover:bg-nx-b3 grid min-h-[44px] w-full items-center gap-3 rounded-[8px] px-2.5 py-1.5 text-left text-[length:var(--nx-fs)] focus-visible:outline-offset-[-2px]",
                selected && "bg-nx-b3"
              )}
              style={{ gridTemplateColumns: columns }}
            >
              {cells(row)}
            </button>
          );
          if (!row.project) return <div key={row.key}>{button}</div>;
          return (
            <ContextMenu key={row.key}>
              <ContextMenuTrigger asChild>{button}</ContextMenuTrigger>
              <ContextMenuContent>
                <ProjectActionItems context groups={menuFor(row.project)} />
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>
    </div>
  );
}
