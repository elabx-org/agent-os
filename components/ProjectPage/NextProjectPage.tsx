"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSnapshot } from "valtio";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Folder,
  FolderOpen,
  GitBranch,
  GitPullRequest,
  Laptop,
  MessageSquare,
  MoreHorizontal,
  Pin,
  PinOff,
  Play,
  Plus,
  Settings,
  Workflow,
} from "lucide-react";
import { useBackgroundAgentsByProject } from "@/components/BackgroundAgents";
import { useMocks } from "@/components/Mocks/data";
import {
  MachineNameChip,
  RunChip,
  pinAction,
  useHereLabel,
} from "@/components/Projects/NextProjectList";
import {
  ProjectActionItems,
  projectActionGroups,
} from "@/components/Projects/projectActions";
import { showPull } from "@/components/Pulls/nav";
import { toRows } from "@/components/Pulls/filters";
import { PullRow } from "@/components/Pulls/PullRow";
import {
  PipelinesSheet,
  type PipelinesAt,
} from "@/components/Runs/PipelinesSheet";
import { RunMark } from "@/components/Runs/RunMark";
import { RunRow } from "@/components/Runs/RunRow";
import { MoveToWorktreeSheetPageHost } from "@/components/Session/MoveToWorktreeSheet";
import { useSessionListMutations } from "@/components/SessionList/hooks/useSessionListMutations";
import {
  useSpreadFold,
  useSpreadPages,
} from "@/components/views/SessionSpread";
import type { PageProps } from "@/components/WorkspacePage";
import { ActionSheet, type SheetAction } from "@/components/ui/action-sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useDevServersQuery } from "@/data/dev-servers";
import { useGitStatus } from "@/data/git/queries";
import { useTabMachineId } from "@/data/machines";
import { usePipelines } from "@/data/pipelines";
import {
  useMergedTodayQuery,
  useUpdateProjectPlacement,
} from "@/data/projects";
import { usePulls } from "@/data/pulls";
import { useRuns } from "@/data/runs";
import { useFlag } from "@/hooks/useFlags";
import { useIsNative } from "@/hooks/useIsNative";
import { useLayoutMode, type LayoutMode } from "@/hooks/useLayoutMode";
import { useNeedsYou } from "@/hooks/useNeedsYou";
import { displayTitle, useListTitles } from "@/hooks/useSessionTitles";
import { useViewport } from "@/hooks/useViewport";
import type { Session } from "@/lib/db";
import {
  registerNavHandlers,
  registerPageBack,
  runNav,
} from "@/lib/nav-actions";
import { nativeCaps } from "@/lib/native-bridge";
import { withoutPaused } from "@/lib/paused";
import type { ProjectWithDevServers } from "@/lib/projects";
import {
  approvalLine,
  instructionCount,
  keptFileNames,
  needsApproval,
  projectNeeds,
  pullsByProject,
  suggestionsLine,
  type ProjectNeed,
} from "@/lib/projects-view";
import { statusWord } from "@/lib/pulls/words";
import { runStateWord, whenText } from "@/lib/runs/format";
import { cn } from "@/lib/utils";
import { mobileNavActions } from "@/stores/mobileNav";
import { openNew } from "@/stores/newSurface";
import { ProjectTodosCard } from "@/components/Todos/ProjectTodosCard";
import { placesStore } from "@/stores/places";
import { openProjectSettings } from "@/stores/projectSettings";
import { backPage, openPage } from "@/stores/workspacePage";
import { ProjectPlaceRow } from "./ProjectPlaceRow";
import {
  AgentsSection,
  InstructionsSection,
  MergedTodaySection,
  ProjectScripts,
  RunningSection,
  SessionsSection,
} from "./ProjectSections";
import { useProjectContinue } from "./useProjectContinue";

type Tab =
  | "overview"
  | "sessions"
  | "runs"
  | "pulls"
  | "pipelines"
  | "instructions"
  | "mocks";

/** The page padding per posture, as the project page had it */
const PAD: Record<LayoutMode, string> = {
  phone: "px-4 pt-[15px]",
  "duo-closed": "pt-[18px] pr-2 pl-5",
  tabletop: "px-4 pt-4",
  "duo-open": "pt-5 pr-5 pl-6",
  book: "pt-5 pr-5 pl-6",
  desktop: "pt-5 pr-5 pl-6",
};

function home(dir: string): string {
  return dir.replace(/^\/config(?=\/|$)/, "~");
}

/** How many of a list's rows the Overview's cards show */
const CARD_ROWS = 3;

/** A card on the Overview: its title, an action on the right, its rows */
function Card({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="bg-nx-b2 border-nx-ln flex min-w-0 flex-col gap-2 rounded-[var(--nx-card-radius)] border p-3"
    >
      <div className="flex min-h-[30px] min-w-0 items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-[length:var(--nx-fs)] font-semibold">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A small grey button on a card */
function CardButton({
  onClick,
  children,
  label,
}: {
  onClick: () => void;
  children: ReactNode;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="bg-nx-b3 border-nx-ln text-foreground hover:bg-nx-b4 nx-desk:h-[26px] nx-desk:text-[12px] inline-flex h-[38px] flex-none items-center gap-1.5 rounded-full border px-3 text-[14px] font-medium whitespace-nowrap"
    >
      {children}
    </button>
  );
}

/** A row on a card or in the Needs you strip: at least 44px, opens a thing */
function LineRow({
  leading,
  title,
  line,
  trailing,
  onClick,
}: {
  leading?: ReactNode;
  title: ReactNode;
  line?: ReactNode;
  trailing?: ReactNode;
  onClick?: () => void;
}) {
  const body = (
    <>
      {leading}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[length:var(--nx-fs)] font-medium">
          {title}
        </span>
        {line && (
          <span className="text-nx-t3 truncate text-[length:var(--nx-fs-sm)]">
            {line}
          </span>
        )}
      </span>
      {trailing}
    </>
  );
  const cls =
    "flex min-h-[44px] w-full min-w-0 items-center gap-2.5 rounded-[10px] px-1.5 py-1 text-left";
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      className={cn(cls, "hover:bg-nx-b3 active:bg-nx-b3")}
    >
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

const chevron = (
  <ChevronRight aria-hidden className="text-nx-t3 h-4 w-4 flex-none" />
);

/**
 * A project's page in the new look (Labs' New look): its name, where it
 * runs and its branch, New session and Pin; then Overview (what waits on
 * you, the open sessions, the latest run, pull requests, pipelines and
 * instructions) and a tab for each list. The lists are the ones their own
 * pages show, narrowed to this project; a tab whose data isn't on
 * (Runs, Pull requests, Pipelines) isn't offered
 */
export function NextProjectPage({
  project,
  view,
  onOpenSession,
  pipeline,
}: Omit<PageProps<"project">, "page"> & {
  project: ProjectWithDevServers;
  /** Opened from Find on a pipeline: its tab, with that file's sheet */
  pipeline?: string;
}) {
  const mode = useLayoutMode();
  const native = useIsNative();
  const { isTouch } = useViewport();
  const desk = mode === "desktop" && !isTouch && !native;
  const scrollRef = useRef<HTMLDivElement>(null);
  const spread = useSpreadPages(scrollRef, useSpreadFold());
  const uncategorized = project.is_uncategorized;
  const {
    runs: runsOn,
    pullRequests: pullsOn,
    todos: todosOn,
  } = useSnapshot(placesStore);
  const pipelinesOn = useFlag("pipelines") && runsOn && !uncategorized;
  const hereName = useHereLabel();
  const tabMachine = useTabMachineId();
  const { sessions: all, sessionStatuses: statuses } = view;

  // Its sessions, workers left to their conductor's view
  const sessions = useMemo(
    () =>
      all.filter(
        (s) =>
          !s.conductor_session_id &&
          (s.project_id || "uncategorized") === project.id
      ),
    [all, project.id]
  );
  const titles = useListTitles(sessions);
  const openSessions = useMemo(
    () =>
      withoutPaused(sessions).filter((s) => {
        const status = statuses[s.id]?.status;
        return !!status && status !== "dead";
      }),
    [sessions, statuses]
  );
  const everyActive = useMemo(() => withoutPaused(all), [all]);
  const { waiting } = useNeedsYou(everyActive, statuses);
  const waitingHere = useMemo(
    () => waiting.filter((s) => sessions.some((x) => x.id === s.id)),
    [waiting, sessions]
  );
  const recent = [...sessions].sort((a, b) =>
    b.updated_at.localeCompare(a.updated_at)
  );
  const latestSession =
    recent.find((s) => s.working_directory === project.working_directory) ??
    recent[0];

  const agents = useBackgroundAgentsByProject(view.projects)[project.id] ?? [];
  const { data: allServers = [] } = useDevServersQuery();
  const servers = allServers.filter((s) => s.project_id === project.id);
  const { data: git } = useGitStatus(project.working_directory, {
    enabled: !uncategorized,
  });
  const { data: merged = [] } = useMergedTodayQuery(
    uncategorized ? undefined : project.id
  );

  // The lists their own pages read, narrowed to this project
  const runsQuery = useRuns(
    { project: project.id, limit: 20 },
    runsOn && !uncategorized
  );
  const runs = runsQuery.data?.runs ?? [];
  const latestRun = runs[0] ?? null;
  const pullsQuery = usePulls();
  const pullsData = pullsQuery.data;
  const pulls = useMemo(
    () =>
      pullsData?.state === "ok"
        ? (pullsByProject(pullsData.repos, pullsData.pulls).get(project.id) ??
          [])
        : [],
    [pullsData, project.id]
  );
  const pullRows = useMemo(() => toRows(pulls, new Map()), [pulls]);
  const pipelinesQuery = usePipelines(project.id, pipelinesOn);
  const pipelines = pipelinesQuery.data?.pipelines ?? [];
  const { data: mocks } = useMocks();
  const projectMocks = (mocks ?? []).filter(
    (m) => m.projectId === project.id && !m.archived
  );
  const instructions = project.instructions?.trim() ?? "";
  const suggestions = project.suggestions ?? 0;

  const needs = projectNeeds({
    waiting: waitingHere.map((s) => ({
      id: s.id,
      title: displayTitle(s, titles).title,
    })),
    pipelines: pipelinesOn ? pipelines : [],
    pulls: pullsOn ? pulls : [],
    suggestions: uncategorized ? 0 : suggestions,
  });

  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: "overview", label: "Overview" },
    { id: "sessions", label: "Sessions", count: openSessions.length },
    ...(runsOn && !uncategorized ? [{ id: "runs" as Tab, label: "Runs" }] : []),
    ...(pullsOn && !uncategorized
      ? [{ id: "pulls" as Tab, label: "Pull requests", count: pulls.length }]
      : []),
    ...(pipelinesOn
      ? [
          {
            id: "pipelines" as Tab,
            label: "Pipelines",
            count: pipelines.length,
          },
        ]
      : []),
    ...(!uncategorized
      ? [{ id: "instructions" as Tab, label: "Instructions" }]
      : []),
    ...(projectMocks.length
      ? [{ id: "mocks" as Tab, label: "Mocks", count: projectMocks.length }]
      : []),
  ];
  const [tabState, setTab] = useState<Tab>(pipeline ? "pipelines" : "overview");
  const tab = tabs.some((t) => t.id === tabState) ? tabState : "overview";

  const [pipelinesAt, setPipelinesAt] = useState<PipelinesAt | null>(() =>
    pipeline && pipelinesOn ? { project: project.id, file: pipeline } : null
  );
  const placement = useUpdateProjectPlacement();
  const mutations = useSessionListMutations({
    onSelectSession: (id) => {
      const session = all.find((s) => s.id === id);
      if (session) onOpenSession(session);
    },
  });
  const elsewhere = useProjectContinue(project, sessions, statuses, titles);

  const [renaming, setRenaming] = useState(false);
  const keepName = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  // The column (the web's, or the iOS app's own) draws ⋯; the phone's tab
  // bar, the desktop and the iOS app before it takes the column don't
  const appBar = native && !nativeCaps().column;
  const ownMore = appBar || mode === "phone" || mode === "desktop";
  useEffect(() => {
    if (ownMore) return;
    return registerNavHandlers({
      openProjectSettings: () => setSheetOpen(true),
    });
  }, [ownMore]);
  useEffect(() => {
    if (sheetOpen) return registerPageBack("Close", () => setSheetOpen(false));
  }, [sheetOpen]);

  const newSession = () => view.handleNewSessionInProject(project.id);
  const settings = uncategorized
    ? undefined
    : () => openProjectSettings(project.id);
  const openView = (m: "files" | "git") =>
    latestSession
      ? () => {
          onOpenSession(latestSession);
          mobileNavActions.requestViewMode(m, latestSession.id);
        }
      : undefined;
  const handlers = {
    onNewSession: newSession,
    onNewBackgroundAgent: uncategorized
      ? undefined
      : () => openNew({ projectId: project.id, runAs: "background" }),
    onOpenTerminal: () => view.handleOpenTerminal(project.id),
    onEdit: settings,
    onStartDevServer: uncategorized
      ? undefined
      : () => view.handleStartDevServer(project.id),
    onContinueElsewhere: elsewhere.continueElsewhere,
    onDelete: uncategorized
      ? undefined
      : () => {
          backPage();
          mutations.handleDeleteProject(project.id);
        },
  };
  const rename = (name: string) => {
    if (name && name !== project.name)
      mutations.handleRenameProject(project.id, name);
  };
  /** The project's actions, then Files and Changes, then Delete */
  const menuGroups = (sheet: boolean): SheetAction[][] => {
    const base = projectActionGroups(
      project,
      sheet
        ? { ...handlers, onRename: rename }
        : { ...handlers, onStartRename: () => setRenaming(true) }
    );
    const files = openView("files");
    const changes = openView("git");
    const views: SheetAction[] = [
      ...(files ? [{ label: "Files", icon: Folder, onSelect: files }] : []),
      ...(changes
        ? [{ label: "Changes", icon: GitBranch, onSelect: changes }]
        : []),
    ];
    if (!views.length) return base;
    return uncategorized
      ? [...base, views]
      : [...base.slice(0, -1), views, ...base.slice(-1)];
  };

  const openNeed = (need: ProjectNeed) => {
    if (need.kind === "session") {
      const session = all.find((s) => s.id === need.id);
      if (session) onOpenSession(session);
    } else if (need.kind === "pipeline")
      setPipelinesAt({ project: project.id, file: need.file });
    else if (need.kind === "pull") showPull(need.repo, need.number, false);
    else openProjectSettings(project.id);
  };

  const now = Date.now();
  const pinned = !!project.pinned;
  const togglePin = () => pinAction(project, placement.mutate).onSelect?.();

  const title = renaming ? (
    <input
      ref={nameInput}
      autoFocus
      defaultValue={project.name}
      aria-label="Project name"
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => {
        if (!keepName.current) rename(e.currentTarget.value.trim());
        keepName.current = false;
        setRenaming(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.preventDefault();
          keepName.current = true;
          e.currentTarget.blur();
        }
      }}
      className="border-primary w-full min-w-0 border-b bg-transparent outline-none"
    />
  ) : (
    project.name
  );

  const chips = (
    <>
      <MachineNameChip name={hereName} server={!tabMachine} />
      {git?.branch && (
        <span className="bg-nx-b3 text-nx-t2 nx-desk:h-[22px] nx-desk:text-[12px] inline-flex h-6 max-w-[14rem] min-w-0 flex-none items-center gap-1 rounded-full px-2 text-[13px] font-medium">
          <GitBranch aria-hidden className="h-3.5 w-3.5 flex-none" />
          <span className="truncate">{git.branch}</span>
        </span>
      )}
    </>
  );

  const moreButton = (
    <button
      type="button"
      aria-label="Project actions"
      onClick={isTouch ? () => setSheetOpen(true) : undefined}
      className={cn(
        "text-nx-t2 hover:bg-nx-b3 grid flex-none place-items-center rounded-full",
        desk ? "h-[var(--nx-btn-sm)] w-[var(--nx-btn-sm)]" : "size-[44px]"
      )}
    >
      <MoreHorizontal className="h-[18px] w-[18px]" />
    </button>
  );
  const more = isTouch ? (
    moreButton
  ) : (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{moreButton}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => {
          if (!nameInput.current) return;
          e.preventDefault();
          nameInput.current.focus();
        }}
      >
        <ProjectActionItems groups={menuGroups(false)} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const pinButton = !uncategorized && (
    <button
      type="button"
      onClick={togglePin}
      aria-pressed={pinned}
      aria-label={pinned ? "Unpin project" : "Pin project"}
      className={cn(
        "pill pill-secondary flex-none whitespace-nowrap",
        desk && "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
      )}
    >
      {pinned ? (
        <PinOff aria-hidden className="h-4 w-4 flex-none" />
      ) : (
        <Pin aria-hidden className="h-4 w-4 flex-none" />
      )}
      {pinned ? "Unpin" : "Pin"}
    </button>
  );
  const newButton = (
    <button
      type="button"
      onClick={newSession}
      className={cn(
        "pill pill-primary flex-none whitespace-nowrap active:opacity-80",
        desk
          ? "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
          : "min-w-0 flex-1 @3xl/page:flex-none"
      )}
    >
      <Plus aria-hidden className="h-4 w-4 flex-none" strokeWidth={2.4} />
      New session
    </button>
  );

  const tabRow = (
    // Scrolls sideways: a label is never wrapped or cut
    <div className="-mx-1 min-w-0 overflow-x-auto px-1 [scrollbar-width:none]">
      <div
        role="tablist"
        aria-label={`${project.name} sections`}
        className="bg-nx-b2 inline-flex w-max gap-0.5 rounded-full p-[3px]"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={t.id === tab}
            onClick={() => setTab(t.id)}
            className={cn(
              "flex flex-none items-center gap-1.5 rounded-full font-medium whitespace-nowrap",
              desk
                ? "h-[26px] px-3 text-[length:var(--nx-fs-sm)]"
                : "h-11 px-4 text-[15px]",
              t.id === tab
                ? "bg-nx-b4 text-foreground"
                : "text-nx-t2 hover:text-foreground"
            )}
          >
            {t.label}
            {!!t.count && (
              <span className="text-nx-t3 tabular-nums">{t.count}</span>
            )}
          </button>
        ))}
      </div>
    </div>
  );

  // Where the project's page header goes: the desktop's bar, else a large
  // title with its chips and buttons under it
  const back =
    !spread && (appBar || mode === "phone") ? (
      <button
        type="button"
        onClick={() => runNav("back")}
        className="text-nx-t2 active:bg-nx-b3 -ml-2 flex h-[44px] w-max items-center gap-0.5 rounded-full pr-3 pl-1 text-[15px]"
      >
        <ChevronLeft aria-hidden className="h-5 w-5" />
        Back
      </button>
    ) : null;

  const deskBar = (
    <header className="border-nx-ln flex h-[var(--nx-topbar)] flex-none items-center gap-2 overflow-hidden border-b px-3.5">
      <button
        type="button"
        onClick={() => runNav("projects")}
        className="text-nx-t3 hover:text-foreground flex flex-none items-center gap-1 text-[length:var(--nx-fs-sm)]"
      >
        <FolderOpen aria-hidden className="h-3.5 w-3.5" />
        Projects
        <ChevronRight aria-hidden className="h-3.5 w-3.5" />
      </button>
      <h1 className="min-w-0 shrink truncate text-[0.875rem] font-semibold">
        {title}
      </h1>
      <span className="flex min-w-0 shrink items-center gap-1.5 overflow-hidden">
        {chips}
      </span>
      <span className="min-w-2 flex-1" />
      {pinButton}
      {settings && (
        <button
          type="button"
          onClick={settings}
          className="pill pill-secondary hidden h-[var(--nx-btn-sm)] flex-none px-3 text-[length:var(--nx-fs-sm)] whitespace-nowrap min-[1100px]:inline-flex"
        >
          <Settings aria-hidden className="h-4 w-4 flex-none" />
          Project settings
        </button>
      )}
      {more}
      {newButton}
    </header>
  );

  const touchHead = (
    <header className="flex min-w-0 flex-col gap-2">
      {back}
      <div className="flex min-w-0 items-end gap-2">
        <h1 className="t-large min-w-0 flex-1 [overflow-wrap:anywhere]">
          {title}
        </h1>
        {ownMore && more}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">{chips}</div>
      <div className="flex min-w-0 items-center gap-2.5">
        {newButton}
        {pinButton}
      </div>
    </header>
  );

  // ---- The tabs' contents ----
  const needsStrip = needs.length > 0 && (
    <section
      aria-label="Needs you"
      className="bg-nx-warn-bg flex min-w-0 flex-col gap-1 rounded-[var(--nx-card-radius)] p-2.5"
    >
      <h2 className="text-nx-warn px-1.5 text-[length:var(--nx-fs-sm)] font-semibold">
        Needs you
      </h2>
      {needs.map((need) => {
        const key =
          need.kind === "session"
            ? `s:${need.id}`
            : need.kind === "pipeline"
              ? `p:${need.file}`
              : need.kind === "pull"
                ? `r:${need.repo}#${need.number}`
                : "instructions";
        const Icon =
          need.kind === "session"
            ? MessageSquare
            : need.kind === "pipeline"
              ? Workflow
              : need.kind === "pull"
                ? GitPullRequest
                : BookOpen;
        const [main, line] =
          need.kind === "session"
            ? [need.title, "Waiting for you"]
            : need.kind === "pipeline"
              ? [need.name, need.line]
              : need.kind === "pull"
                ? [`#${need.number} ${need.title}`, "Waiting for your review"]
                : [suggestionsLine(need.count), "Instructions"];
        return (
          <LineRow
            key={key}
            leading={
              <Icon aria-hidden className="text-nx-warn h-4 w-4 flex-none" />
            }
            title={main}
            line={line}
            trailing={chevron}
            onClick={() => openNeed(need)}
          />
        );
      })}
    </section>
  );

  const awayRows = (
    <>
      <ProjectPlaceRow
        ids={elsewhere.hereIds}
        away={elsewhere.away}
        onOpen={elsewhere.continueElsewhere}
      />
      {elsewhere.away.map((group) => (
        <div
          key={group.machine}
          className="bg-nx-b2 flex min-h-[44px] items-center gap-3 rounded-[var(--nx-card-radius)] px-3 py-2"
        >
          <Laptop aria-hidden className="text-nx-t3 h-5 w-5 flex-none" />
          <p className="min-w-0 flex-1 text-[length:var(--nx-fs)]">
            {group.chats.length === 1
              ? "1 chat is live"
              : `${group.chats.length} chats are live`}{" "}
            on {group.name}
          </p>
          <CardButton onClick={() => elsewhere.bringBack(group)}>
            {hereName ? `Work on ${hereName}` : "Bring back"}
          </CardButton>
        </div>
      ))}
    </>
  );

  const sessionList = (list: Session[]) => (
    <SessionsSection
      sessions={list}
      statuses={statuses}
      titles={titles}
      activeSessionId={view.activeSession?.id}
      projects={view.projects}
      actions={mutations}
      onOpenSession={onOpenSession}
    />
  );

  const overviewLeft = (
    <div className="flex min-w-0 flex-col gap-3.5">
      {needsStrip}
      {awayRows}
      {openSessions.length > 0 ? (
        sessionList(openSessions)
      ) : (
        <p className="text-nx-t3 px-1 text-[length:var(--nx-fs)]">
          No open sessions in {project.name}.
        </p>
      )}
      <RunningSection
        servers={servers.filter((s) => s.status !== "stopped")}
        onRestart={mutations.handleRestartDevServer}
        onStop={mutations.handleStopDevServer}
        onRemove={mutations.handleRemoveDevServer}
      />
      {!uncategorized && <ProjectScripts project={project} />}
    </div>
  );

  const kept = keptFileNames(latestRun?.command?.kept);
  const runCard = runsOn && !uncategorized && (
    <Card
      title="Latest run"
      action={<CardButton onClick={() => setTab("runs")}>All runs</CardButton>}
    >
      {latestRun ? (
        <>
          <LineRow
            leading={<RunMark state={latestRun.state} />}
            title={latestRun.title}
            line={`${runStateWord(latestRun.state)} · ${latestRun.where} · ${whenText(latestRun.startedAt, now)}`}
            trailing={chevron}
            onClick={() => openPage({ kind: "runs", runId: latestRun.id })}
          />
          {kept.length > 0 && (
            <p className="text-nx-t3 truncate px-1.5 text-[length:var(--nx-fs-sm)]">
              Kept: {kept.join(", ")}
            </p>
          )}
        </>
      ) : (
        <p className="text-nx-t3 px-1.5 text-[length:var(--nx-fs-sm)]">
          {runsQuery.isPending ? "Reading runs…" : "No runs yet."}
        </p>
      )}
    </Card>
  );

  const pullCard = pullsOn && !uncategorized && (
    <Card
      title="Pull requests"
      action={
        pulls.length > 0 ? (
          <CardButton onClick={() => setTab("pulls")}>
            {pulls.length} open
          </CardButton>
        ) : undefined
      }
    >
      {pulls.length ? (
        pulls
          .slice(0, CARD_ROWS)
          .map((p) => (
            <LineRow
              key={`${p.repo}#${p.number}`}
              leading={
                <GitPullRequest
                  aria-hidden
                  className="text-nx-t2 h-4 w-4 flex-none"
                />
              }
              title={`#${p.number} ${p.title}`}
              line={
                p.reviewRequested
                  ? "Waiting for your review"
                  : (statusWord(p) ?? "Open")
              }
              trailing={chevron}
              onClick={() => showPull(p.repo, p.number, false)}
            />
          ))
      ) : (
        <p className="text-nx-t3 px-1.5 text-[length:var(--nx-fs-sm)]">
          {pullsQuery.isPending
            ? "Reading pull requests…"
            : pullsData && pullsData.state !== "ok"
              ? "Pull requests couldn't be read."
              : "No open pull requests."}
        </p>
      )}
    </Card>
  );

  const pipelineRows = (list: typeof pipelines) =>
    list.map((p) => {
      const approve = needsApproval(p);
      const steps = p.steps?.length;
      return (
        <LineRow
          key={p.file}
          leading={
            <Workflow aria-hidden className="text-nx-t2 h-4 w-4 flex-none" />
          }
          title={p.name ?? p.file}
          line={[
            steps ? `${steps} step${steps === 1 ? "" : "s"}` : null,
            approvalLine(p),
          ]
            .filter(Boolean)
            .join(" · ")}
          trailing={
            // Both open it on the Pipelines sheet: its own Run and Approve
            // ask, as the owner, what they always ask
            !p.error && (
              <CardButton
                onClick={() =>
                  setPipelinesAt({ project: project.id, file: p.file })
                }
                label={`${approve ? "Review" : "Run"} ${p.name ?? p.file}`}
              >
                {!approve && (
                  <Play aria-hidden className="h-3.5 w-3.5 fill-current" />
                )}
                {approve ? "Review" : "Run"}
              </CardButton>
            )
          }
        />
      );
    });

  const pipelineCard = pipelinesOn && (
    <Card
      title="Pipelines"
      action={
        pipelines.length > CARD_ROWS ? (
          <CardButton onClick={() => setTab("pipelines")}>All</CardButton>
        ) : undefined
      }
    >
      {pipelines.length ? (
        pipelineRows(pipelines.slice(0, CARD_ROWS))
      ) : (
        <p className="text-nx-t3 px-1.5 text-[length:var(--nx-fs-sm)]">
          {pipelinesQuery.isPending
            ? "Reading pipelines…"
            : pipelinesQuery.isError
              ? "Pipelines couldn't be read."
              : "No pipelines saved here yet."}
        </p>
      )}
    </Card>
  );

  const count = instructionCount(instructions);
  const instructionsCard = !uncategorized && (
    <Card
      title="Instructions"
      action={
        settings ? <CardButton onClick={settings}>Open</CardButton> : undefined
      }
    >
      <p className="text-nx-t2 px-1.5 text-[length:var(--nx-fs-sm)]">
        {count === 0
          ? "No instructions yet."
          : `${count} instruction${count === 1 ? "" : "s"} every session here follows.`}
      </p>
      {suggestions > 0 && (
        <button
          type="button"
          onClick={settings}
          className="bg-nx-acbg text-nx-ac2 inline-flex min-h-[30px] max-w-full items-center self-start rounded-full px-3 py-1 text-left text-[length:var(--nx-fs-sm)] font-medium"
        >
          {suggestionsLine(suggestions)}
        </button>
      )}
    </Card>
  );

  // Labs' To-dos: this project's, as a count; the page has the rest
  const todoCard = todosOn && !uncategorized && (
    <ProjectTodosCard
      project={project}
      target={tabMachine}
      Card={Card}
      CardButton={CardButton}
    />
  );

  const overviewRight = (
    <div className="flex min-w-0 flex-col gap-3">
      {todoCard}
      {runCard}
      {pullCard}
      {pipelineCard}
      {instructionsCard}
    </div>
  );

  const empty = (text: string) => (
    <p className="text-nx-t3 px-1 text-[length:var(--nx-fs)]">{text}</p>
  );

  let content: ReactNode = null;
  if (tab === "sessions")
    content = (
      <div className="flex min-w-0 flex-col gap-3.5">
        {sessions.length ? sessionList(sessions) : empty("No sessions yet.")}
        <AgentsSection agents={agents} />
      </div>
    );
  else if (tab === "runs")
    content = (
      <div className="@container flex min-w-0 flex-col gap-1.5">
        {runs.length
          ? runs.map((run) => (
              <RunRow
                key={run.id}
                run={run}
                now={now}
                wide={desk}
                flat={desk}
                onOpen={(r) => openPage({ kind: "runs", runId: r.id })}
              />
            ))
          : empty(
              runsQuery.isPending
                ? "Reading runs…"
                : runsQuery.isError
                  ? "Runs couldn't be read."
                  : "No runs yet."
            )}
      </div>
    );
  else if (tab === "pulls")
    content = (
      <div className="flex min-w-0 flex-col gap-3.5">
        {pullRows.length ? (
          <ul className={cn("flex flex-col", desk ? "gap-px" : "gap-1.5")}>
            {pullRows.map((row) => (
              <li key={`${row.item.repo}#${row.item.number}`}>
                <PullRow
                  row={row}
                  now={now}
                  flat={desk}
                  short={mode === "phone" || mode === "duo-closed"}
                  selected={false}
                  onOpen={(r) => showPull(r.item.repo, r.item.number, false)}
                />
              </li>
            ))}
          </ul>
        ) : (
          empty(
            pullsQuery.isPending
              ? "Reading pull requests…"
              : pullsData && pullsData.state !== "ok"
                ? "Pull requests couldn't be read."
                : "No open pull requests."
          )
        )}
        <MergedTodaySection prs={merged} />
      </div>
    );
  else if (tab === "pipelines")
    content = (
      <div className="flex min-w-0 flex-col gap-2">
        {pipelines.length
          ? pipelineRows(pipelines)
          : empty(
              pipelinesQuery.isPending
                ? "Reading pipelines…"
                : "No pipelines saved here yet."
            )}
        <div>
          <CardButton
            onClick={() => setPipelinesAt({ project: project.id, file: null })}
          >
            <Workflow aria-hidden className="h-3.5 w-3.5" />
            Open pipelines
          </CardButton>
        </div>
      </div>
    );
  else if (tab === "instructions")
    content =
      instructions || suggestions ? (
        <InstructionsSection
          text={instructions || undefined}
          suggestions={suggestions}
          onEdit={settings}
        />
      ) : (
        <div className="flex min-w-0 flex-col items-start gap-2">
          {empty("No instructions yet.")}
          {settings && <CardButton onClick={settings}>Add some</CardButton>}
        </div>
      );
  else if (tab === "mocks")
    content = (
      <div className="flex min-w-0 flex-col gap-1">
        {projectMocks.map((m) => (
          <LineRow
            key={m.url}
            title={m.title}
            line={m.status[0].toUpperCase() + m.status.slice(1)}
            trailing={chevron}
            onClick={() => openPage({ kind: "mocks", projectId: project.id })}
          />
        ))}
      </div>
    );

  const overview = (
    <div className="grid min-w-0 gap-3.5 @3xl/page:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
      {overviewLeft}
      {overviewRight}
    </div>
  );

  const sheets = (
    <>
      <ActionSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        title={project.name}
        description={home(project.working_directory)}
        groups={menuGroups(true)}
      />
      <PipelinesSheet
        open={!!pipelinesAt}
        onClose={() => setPipelinesAt(null)}
        at={pipelinesAt}
        defaultSession={null}
      />
      <MoveToWorktreeSheetPageHost sessions={sessions} />
    </>
  );

  const path = (
    <span className="text-nx-t3 min-w-0 truncate text-[length:var(--nx-fs-sm)]">
      {home(project.working_directory)}
    </span>
  );

  const bottom =
    "pb-[max(1.5rem,var(--pane-inset-bottom,env(safe-area-inset-bottom)))]";

  if (spread)
    // Across both pages (the list put away): the project and its sessions
    // on the left, the cards or the open list on the right; nothing on the fold
    return (
      <div className="@container/page flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          className={cn(
            "min-h-0 flex-1 overflow-y-auto overscroll-contain pt-5",
            bottom
          )}
        >
          <div
            className="grid items-start"
            style={{
              gridTemplateColumns: `${spread.left}px ${spread.gutter}px ${spread.right}px`,
            }}
          >
            <div className="flex min-w-0 flex-col gap-3.5 pr-5 pl-6">
              {touchHead}
              {tabRow}
              {tab === "overview" && overviewLeft}
            </div>
            <div aria-hidden="true" />
            <div className="flex min-w-0 flex-col gap-3.5 px-5">
              {tab === "overview" ? overviewRight : content}
            </div>
          </div>
        </div>
        {sheets}
      </div>
    );

  if (desk)
    return (
      <div className="@container/page flex min-h-0 flex-1 flex-col">
        {deskBar}
        <div className="flex min-w-0 flex-none items-center gap-3 px-3.5 pt-2.5">
          {tabRow}
          <span className="min-w-0 flex-1" />
          {path}
        </div>
        <div
          ref={scrollRef}
          className={cn(
            "min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pt-3.5",
            bottom
          )}
        >
          {tab === "overview" ? overview : content}
        </div>
        {sheets}
      </div>
    );

  return (
    <div className="@container/page flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        className={cn(
          "min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain",
          bottom,
          PAD[mode]
        )}
      >
        <div className="flex max-w-[960px] min-w-0 flex-col gap-3.5">
          {touchHead}
          {path}
          {tabRow}
          {tab === "overview" ? overview : content}
        </div>
      </div>
      {sheets}
    </div>
  );
}
