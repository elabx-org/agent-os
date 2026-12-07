"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useSnapshot } from "valtio";
import {
  ChevronDown,
  Folder,
  FolderOpen,
  Laptop,
  Pin,
  Plus,
  Search,
  Server,
  Settings,
} from "lucide-react";
import { AppLogo } from "@/components/SessionList/SessionListHeader";
import {
  SnoozeGlyph,
  UnreadDot,
  useMachineSessions,
  useRowMarks,
  type RowMark,
  usePinnedHere,
} from "@/components/Attention/RowMarks";
import {
  attentionKey,
  useAttention,
  useAttentionActions,
} from "@/data/attention";
import { PASSED_SHOWN } from "@/lib/attention/rules";
import { columnIcon } from "@/components/ControlColumn/icons";
import { PickerItem } from "@/components/Machines/MachineChip";
import {
  openOnMachine,
  useOtherMachinesNow,
} from "@/components/Machines/useOtherMachinesNow";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Session } from "@/lib/db";
import type { SessionStatus } from "@/components/views/types";
import {
  isOnline,
  useHereName,
  useMachines,
  useTabMachineId,
} from "@/data/machines";
import { useRunsPlaceCount } from "@/data/runs";
import { useTodoCount } from "@/data/todos";
import { usePullCount } from "@/data/pulls";
import { useNeedsYou } from "@/hooks/useNeedsYou";
import { displayTitle, useListTitles } from "@/hooks/useSessionTitles";
import { isMacLike } from "@/hooks/useViewShortcuts";
import { useMacApp } from "@/hooks/useMacHost";
import { switchMachine } from "@/lib/client/machine";
import { runNav } from "@/lib/nav-actions";
import { isLimitShown } from "@/lib/limits/types";
import { withoutPaused } from "@/lib/paused";
import { placesFor, type Place } from "@/lib/places";
import { sessionCounts, sidebarProjectSection } from "@/lib/projects-view";
import { countLabel } from "@/lib/pulls/words";
import { openPlace } from "@/lib/places-open";
import { serverNameOr } from "@/lib/server-name";
import { cn } from "@/lib/utils";
import { mobileNavStore } from "@/stores/mobileNav";
import { newSurfaceStore } from "@/stores/newSurface";
import { placesStore } from "@/stores/places";
import { runningStore } from "@/stores/running";
import { openPage, workspacePageStore } from "@/stores/workspacePage";
import { PinnedNeedsYou, type DesktopSidebarProps } from "./DesktopSidebar";
import { SIDEBAR_LOOSE, groupSessions, looseSessions, shortAge } from "./model";
import { SimChatSign } from "@/components/Simulator/SimChatSign";

/** The new look's sidebar width (the kit's 224px) */
export const NEXT_SIDEBAR_WIDTH = 224;

/** A count beside a place, from outside the sidebar (Runs: "1 running") */
export type PlaceCounts = Partial<Record<Place["id"], ReactNode>>;

type RowState = "needs" | "work" | "limited" | "idle";

const STATE_WORD: Record<RowState, string> = {
  needs: "needs you",
  work: "working",
  limited: "limited",
  idle: "idle",
};

/**
 * A session's state as a shape and a colour: a turning ring while it works,
 * an amber dot while it needs you (with the words on the right), a hollow
 * ring at a limit, a quiet dot otherwise
 */
function StateMark({ state }: { state: RowState }) {
  if (state === "work")
    return (
      <span
        aria-hidden
        className="border-nx-run-bg border-t-nx-run inline-block h-2.5 w-2.5 flex-none rounded-full border-[1.5px] motion-safe:animate-spin"
      />
    );
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block h-2 w-2 flex-none rounded-full",
        state === "needs" && "bg-nx-warn",
        state === "limited" && "border-nx-warn border-[1.5px]",
        state === "idle" && "bg-nx-t3 opacity-60"
      )}
    />
  );
}

function rowState(
  session: Session,
  statuses: Record<string, SessionStatus>,
  waiting: ReadonlySet<string>
): RowState {
  if (waiting.has(session.id)) return "needs";
  if (isLimitShown(session)) return "limited";
  return statuses[session.id]?.status === "running" ? "work" : "idle";
}

/** The state's word for a spoken name: a snoozed session waiting says so */
function stateWord(state: RowState, mark: RowMark | null, status?: string) {
  return mark?.snooze === "snoozed" && status === "waiting"
    ? "waiting"
    : STATE_WORD[state];
}

/**
 * "Needs you". When it passed over a snooze the moon is the row's leading
 * mark (PassedMark), so the chip is no wider and the name keeps its room
 */
function NeedsChip({ mark }: { mark: RowMark | null }) {
  const passed = mark?.snooze === "passed";
  return (
    <span
      className="nx-count hot"
      title={passed ? PASSED_SHOWN : undefined}
      data-nx={passed ? "snooze-passed" : undefined}
    >
      Needs you
    </span>
  );
}

/** The leading mark of a row whose snooze a request passed over: a hot moon */
function PassedMark() {
  return <SnoozeGlyph className="text-[var(--nx-warn)]" />;
}

/**
 * A snoozed row's end: the fewest words for when ("3 pm", "Thu 8 am"),
 * "End" on hover or focus; the full words in its tooltip and spoken name
 */
function EndSnoozeChip({
  mark,
  title,
  onEnd,
}: {
  mark: RowMark;
  title: string;
  onEnd: () => void;
}) {
  const when = mark.chip || "End";
  return (
    <button
      type="button"
      onClick={onEnd}
      aria-label={`End snooze for ${title}, ${mark.long?.toLowerCase() ?? "snoozed"}`}
      title={`${mark.long ?? "Snoozed"}. Select to end it`}
      data-nx="end-snooze"
      className="nx-count hover:bg-nx-b4 hover:text-foreground focus-visible:text-foreground flex-none rounded-md px-1.5 py-0.5"
    >
      <span className="group-focus-within/snz:hidden group-hover/snz:hidden">
        {when}
      </span>
      <span className="hidden group-focus-within/snz:inline group-hover/snz:inline">
        End
      </span>
    </button>
  );
}

function SessionRow({
  session,
  title,
  state,
  status,
  selected,
  onOpen,
  mark = null,
  onEndSnooze,
}: {
  session: Session;
  title: string;
  state: RowState;
  /** The status poll's word, for a snoozed row's spoken name */
  status?: string;
  selected: boolean;
  onOpen: () => void;
  /** The owner's marks (the new look); null draws the row as before */
  mark?: RowMark | null;
  onEndSnooze?: (key: string) => void;
}) {
  const label = `${title}, ${stateWord(state, mark, status)}${mark?.spoken ?? ""}`;
  const snoozed = mark?.snooze === "snoozed";
  const trailing =
    state === "needs" ? (
      <NeedsChip mark={mark} />
    ) : state === "limited" ? (
      <span className="nx-count">Limited</span>
    ) : (
      <span className="nx-count">{shortAge(session.updated_at)}</span>
    );
  const body = (
    <>
      <span className="grid w-4 flex-none place-items-center">
        {snoozed ? (
          <SnoozeGlyph />
        ) : mark?.snooze === "passed" && state === "needs" ? (
          <PassedMark />
        ) : (
          <StateMark state={state} />
        )}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          mark?.unread && "text-foreground font-semibold",
          snoozed && "text-nx-t3"
        )}
      >
        {title}
      </span>
      {/* "Needs you" already says it in words: the name keeps the room */}
      {mark?.unread && state !== "needs" && <UnreadDot />}
    </>
  );
  // Snoozed: the row holds two buttons, the session and the end of the snooze
  if (snoozed && mark)
    return (
      <div
        aria-current={selected ? "true" : undefined}
        className="nx-row group/snz flex-none !pr-1"
      >
        <button
          type="button"
          onClick={onOpen}
          aria-label={label}
          className="flex min-w-0 flex-1 items-center gap-[9px] self-stretch text-left outline-offset-[-2px]"
        >
          {body}
        </button>
        <EndSnoozeChip
          mark={mark}
          title={title}
          onEnd={() => onEndSnooze?.(mark.key)}
        />
      </div>
    );
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={selected ? "true" : undefined}
      aria-label={label}
      className="nx-row flex-none"
    >
      {body}
      {trailing}
    </button>
  );
}

/** A group's label: its name opens the project, + starts a session there */
function GroupLabel({
  name,
  onOpen,
  onNew,
  current,
}: {
  name: string;
  onOpen?: () => void;
  onNew?: () => void;
  current?: boolean;
}) {
  return (
    <div className="group flex min-w-0 flex-none items-center">
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          aria-current={current ? "page" : undefined}
          className={cn(
            "nx-label hover:text-foreground min-w-0 flex-1 truncate rounded-md text-left",
            current && "text-foreground"
          )}
        >
          {name}
        </button>
      ) : (
        <div className="nx-label min-w-0 flex-1 truncate">{name}</div>
      )}
      {onNew && (
        <button
          type="button"
          onClick={onNew}
          aria-label={`New session in ${name}`}
          className="text-nx-t3 hover:text-foreground hover:bg-nx-b3 mt-2 mr-1 grid h-6 w-6 flex-none place-items-center rounded-md opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

function MoreRow({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="nx-row text-nx-t3 flex-none"
    >
      <span className="w-4 flex-none" />
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  );
}

/** The foot: this machine, a switch to the linked ones, and Settings */
function MachineFoot() {
  const id = useTabMachineId();
  const here = useHereName();
  const { data } = useMachines();
  const linked = data?.machines.filter((m) => m.status === "approved") ?? [];
  const server = serverNameOr(data?.serverName, "This server");
  // useHereName says "this server" for use inside a sentence; here it stands
  // alone as a label
  const name = id ? (here ?? "Another machine") : server;
  const Glyph = id ? Laptop : Server;
  const label = (
    <>
      <Glyph aria-hidden className="text-nx-t3 h-4 w-4 flex-none" />
      <span className="min-w-0 flex-1 truncate text-left">{name}</span>
    </>
  );
  return (
    <div className="border-nx-ln flex h-[var(--nx-topbar)] flex-none items-center gap-1 border-t px-2">
      {linked.length > 0 || id ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`On ${name}. Switch machine`}
              className="nx-row min-w-0 flex-1"
            >
              {label}
              <ChevronDown
                aria-hidden
                className="text-nx-t3 h-3.5 w-3.5 flex-none"
              />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            side="top"
            className="min-w-[14rem]"
          >
            <PickerItem
              icon={Server}
              name={server}
              online
              current={!id}
              onSelect={() => switchMachine(null)}
            />
            {linked.map((m) => (
              <PickerItem
                key={m.id}
                icon={Laptop}
                name={m.name}
                online={isOnline(m)}
                current={m.id === id}
                onSelect={() => isOnline(m) && switchMachine(m.id)}
              />
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <div className="text-nx-t2 flex min-w-0 flex-1 items-center gap-[9px] px-2 text-[length:var(--nx-fs)] font-medium">
          {label}
        </div>
      )}
      <button
        type="button"
        onClick={() => runNav("settings")}
        aria-label="Settings"
        title="Settings"
        className="text-nx-t3 hover:text-foreground hover:bg-nx-b3 grid h-[var(--nx-btn)] w-[var(--nx-btn)] flex-none place-items-center rounded-lg"
      >
        <Settings className="h-4 w-4" />
      </button>
    </div>
  );
}

/** A row from another machine */
interface OtherRow {
  key: string;
  /** Its mark key, for a session (not a background agent) */
  markKey?: string;
  status?: string | null;
  title: string;
  state: RowState;
  open: () => void;
  /** Its machine's name after it: in Pinned, away from its machine's group */
  where?: string;
}

export interface NextSidebarProps extends DesktopSidebarProps {
  /** What a place shows on its right (Runs' "1 running") */
  counts?: PlaceCounts;
}

/**
 * The desktop's sidebar in the new look (Labs' New look, the kit's shell):
 * the brand and New, Find, the places, then the projects with their
 * sessions (what needs you and works first), then the other machines, and
 * this machine and Settings at the foot. Only on the desktop layout, outside
 * the iOS app.
 */
export function NextSidebar({
  view,
  activeSessionId,
  onOpenSession,
  projectsView,
  counts,
}: NextSidebarProps) {
  const { sessions, projects, sessionStatuses } = view;
  const { page } = useSnapshot(workspacePageStore);
  const { open: newOpen } = useSnapshot(newSurfaceStore);
  const { homeTab } = useSnapshot(mobileNavStore);
  const { enabled: running, runners } = useSnapshot(runningStore);
  const { runs } = useSnapshot(placesStore);
  // Asks only while Runs is on (data/runs.ts)
  const runsCount = useRunsPlaceCount();
  // Labs' Pull requests: the server's last count, nothing while it's off
  const { pullRequests, todos, automations } = useSnapshot(placesStore);
  // Labs' Coordinator chats' Library (this sidebar is the new look's)
  const { coordinator: library } = useSnapshot(placesStore);
  const pullCount = usePullCount();
  // Labs' To-dos: how many aren't done, nothing while it's off
  const todoCount = useTodoCount();
  const mac = useMacApp();
  // The server renders the Mac's; others see their own once mounted
  const [findKey, setFindKey] = useState("⌘K");
  useEffect(() => {
    if (!isMacLike()) setFindKey("Ctrl K");
  }, []);

  const active = useMemo(() => withoutPaused(sessions), [sessions]);
  const { waiting } = useNeedsYou(active, sessionStatuses);
  // The owner's marks (the new look): unread, snoozed, pinned. Off, every
  // row and group is drawn as before
  const marksFor = useRowMarks();
  const attention = useAttention();
  const { unsnooze } = useAttentionActions();
  const marksOn = attention.available;
  const machineSessions = useMachineSessions();
  const isPinned = usePinnedHere();
  const pinnedHere = useMemo(
    () =>
      marksOn
        ? active.filter((s) => isPinned(s) && !s.conductor_session_id)
        : [],
    [marksOn, active, isPinned]
  );
  // A pinned session is listed once, in Pinned
  const grouped = useMemo(
    () => (pinnedHere.length ? active.filter((s) => !isPinned(s)) : active),
    [pinnedHere, active, isPinned]
  );
  const waitingIds = useMemo(
    () => new Set(waiting.map((s) => s.id)),
    [waiting]
  );
  const others = useOtherMachinesNow();
  const needsCount =
    waiting.length + others.needs.length + others.blocked.length;

  // Under the places: the owner's pinned projects, else the three most
  // recently used; Projects itself lists every one
  const section = useMemo(
    () => sidebarProjectSection(projects, active),
    [projects, active]
  );
  const projectSessions = useMemo(
    () => sessionCounts(active, sessionStatuses, waitingIds),
    [active, sessionStatuses, waitingIds]
  );
  const projectCount = projects.filter((p) => !p.is_uncategorized).length;
  const loose = useMemo(() => {
    const all = looseSessions(grouped, projects, sessionStatuses, new Set());
    return { all, ...groupSessions(all, sessionStatuses, SIDEBAR_LOOSE) };
  }, [grouped, projects, sessionStatuses]);
  const noProjectId = projects.find((p) => p.is_uncategorized)?.id;

  const rowSessions = useMemo(
    () => [...pinnedHere, ...loose.shown],
    [pinnedHere, loose]
  );
  const titles = useListTitles(rowSessions);

  // The other machines' rows, by machine
  const otherGroups = useMemo(() => {
    const byName = new Map<string, OtherRow[]>();
    const add = (name: string, row: OtherRow) =>
      byName.set(name, [...(byName.get(name) ?? []), row]);
    for (const [items, state] of [
      [others.needs, "needs"],
      [others.working, "work"],
      // Waiting there but snoozed (the new look): quiet, under its machine
      [others.snoozed, "idle"],
    ] as const)
      for (const item of items)
        add(item.tag.name, {
          key: `${item.tag.target}:${item.session.id}`,
          markKey: attentionKey(item.session.id, item.tag.target),
          status: state === "needs" || state === "idle" ? "waiting" : null,
          title: displayTitle(item.session, {}).title,
          state,
          open: () => openOnMachine(item.tag, { session: item.session.id }),
        });
    for (const [items, state] of [
      [others.blocked, "needs"],
      [others.agents, "work"],
    ] as const)
      for (const item of items)
        add(item.tag.name, {
          key: `${item.tag.target}:${item.agent.id}`,
          title: item.agent.name,
          state,
          open: () => openOnMachine(item.tag, {}),
        });
    return [...byName.entries()];
  }, [others]);

  const selectedId = !page && !newOpen ? activeSessionId : undefined;
  const openProjectId =
    page?.kind === "project" || page?.kind === "projectSettings"
      ? page.projectId
      : undefined;
  // Projects, its own place after Now (Now carries the needs-you count)
  const projectsItem = (
    <button
      key="projects"
      type="button"
      onClick={() => runNav("projects")}
      aria-current={page?.kind === "projects" ? "page" : undefined}
      className="nx-row flex-none"
    >
      <FolderOpen aria-hidden className="h-4 w-4 flex-none" />
      <span className="min-w-0 flex-1 truncate">Projects</span>
      {projectCount > 0 && (
        <span
          className="nx-count"
          aria-label={`${projectCount} project${projectCount === 1 ? "" : "s"}`}
        >
          {projectCount}
        </span>
      )}
    </button>
  );
  const places = placesFor(
    { runs, running, runners, pullRequests, todos, automations, library },
    "sidebar"
  );
  // Projects follows Now, or To-dos when it shows (it sits after Now)
  const beforeProjects = places.some((p) => p.id === "todos") ? "todos" : "now";
  const placeCount = (place: Place): ReactNode => {
    if (place.id === "now")
      return needsCount > 0 ? (
        <span className="nx-count hot" aria-label={`${needsCount} need you`}>
          {needsCount}
        </span>
      ) : null;
    if (place.id === "pullRequests")
      return pullCount && pullCount.needYou > 0 ? (
        <span className="nx-count" aria-label={countLabel(pullCount.needYou)}>
          {pullCount.needYou}
        </span>
      ) : null;
    if (place.id === "todos")
      return todoCount > 0 ? (
        <span
          className="nx-count"
          aria-label={`${todoCount} open to-do${todoCount === 1 ? "" : "s"}`}
        >
          {todoCount}
        </span>
      ) : null;
    const count =
      counts?.[place.id] ?? (place.id === "runs" ? runsCount : null);
    return count ? <span className="nx-count">{count}</span> : null;
  };

  if (homeTab === "projects" && projectsView)
    return (
      <aside
        aria-label="Projects"
        className="bg-sidebar-background border-nx-ln flex h-full flex-col border-r"
      >
        <div className="min-h-0 flex-1">{projectsView}</div>
      </aside>
    );

  const row = (s: Session) => (
    <SessionRow
      key={s.id}
      session={s}
      title={displayTitle(s, titles).title}
      state={rowState(s, sessionStatuses, waitingIds)}
      status={sessionStatuses[s.id]?.status}
      selected={s.id === selectedId}
      onOpen={() => onOpenSession(s)}
      mark={marksFor(attentionKey(s.id), {
        status: sessionStatuses[s.id]?.status,
      })}
      onEndSnooze={unsnooze}
    />
  );
  // "3 more · 2 unread": unread sessions the group doesn't show
  const hiddenUnread = (all: Session[], shown: Session[]) => {
    if (!marksOn) return 0;
    const ids = new Set(shown.map((s) => s.id));
    return all.filter(
      (s) =>
        !ids.has(s.id) &&
        marksFor(attentionKey(s.id), {
          status: sessionStatuses[s.id]?.status,
        })?.unread
    ).length;
  };
  const moreText = (more: number, unread: number) =>
    unread > 0 ? `${more} more · ${unread} unread` : `${more} more`;
  // Another machine's pinned sessions, from the lists Now already reads
  const pinnedThere = marksOn
    ? [...machineSessions.values()].filter((r) => attention.pinned(r.key))
    : [];
  const otherRow = (r: OtherRow, machine: string) => {
    const mark = r.markKey ? marksFor(r.markKey, { status: r.status }) : null;
    const snoozed = mark?.snooze === "snoozed";
    const label = `${r.title}, ${stateWord(r.state, mark, r.status ?? undefined)}${mark?.spoken ?? ""}, on ${machine}`;
    const body = (
      <>
        <span className="grid w-4 flex-none place-items-center">
          {snoozed ? (
            <SnoozeGlyph />
          ) : mark?.snooze === "passed" && r.state === "needs" ? (
            <PassedMark />
          ) : (
            <StateMark state={r.state} />
          )}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            mark?.unread && "text-foreground font-semibold",
            snoozed && "text-nx-t3"
          )}
        >
          {r.title}
        </span>
        {r.where && (
          <span
            aria-hidden
            className="text-nx-t3 max-w-[40%] flex-none truncate"
          >
            {r.where}
          </span>
        )}
        {mark?.unread && r.state !== "needs" && <UnreadDot />}
      </>
    );
    if (snoozed && mark)
      return (
        <div key={r.key} className="nx-row group/snz flex-none !pr-1">
          <button
            type="button"
            onClick={r.open}
            aria-label={label}
            className="flex min-w-0 flex-1 items-center gap-[9px] self-stretch text-left outline-offset-[-2px]"
          >
            {body}
          </button>
          <EndSnoozeChip
            mark={mark}
            title={r.title}
            onEnd={() => unsnooze(mark.key)}
          />
        </div>
      );
    return (
      <button
        key={r.key}
        type="button"
        onClick={r.open}
        aria-label={label}
        className="nx-row flex-none"
      >
        {body}
        {r.state === "needs" && <NeedsChip mark={mark} />}
      </button>
    );
  };

  return (
    <aside
      aria-label="AgentOS"
      className="bg-sidebar-background border-nx-ln text-foreground flex h-full min-w-0 flex-col border-r text-[length:var(--nx-fs)]"
    >
      <div className="flex flex-none flex-col gap-1 px-2 pt-2.5">
        {/* Inside the Mac app the window names the app and has New */}
        <div className="mac-hide flex items-center gap-2 px-1.5 pt-1 pb-2">
          <span className="bg-primary grid h-[22px] w-[22px] flex-none place-items-center rounded-md text-white">
            <AppLogo className="h-3.5 w-3.5" />
          </span>
          <span className="min-w-0 flex-1 truncate text-[length:var(--nx-fs)] font-semibold">
            AgentOS
          </span>
          {!newOpen && (
            <button
              type="button"
              onClick={() => runNav("new")}
              className="bg-primary text-primary-foreground inline-flex h-[var(--nx-btn-sm)] flex-none items-center gap-1 rounded-full px-2.5 text-[length:var(--nx-fs-sm)] font-medium hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={2.4} />
              New
            </button>
          )}
        </div>
        {newOpen ? (
          <div aria-current="page" className="nx-row flex-none">
            <Plus className="h-4 w-4 flex-none" />
            New session
          </div>
        ) : (
          <button
            type="button"
            onClick={() => runNav("search")}
            className="bg-nx-b2 text-nx-t3 hover:text-foreground mb-1.5 flex h-[var(--nx-row)] flex-none items-center gap-2 rounded-[var(--nx-row-radius)] px-2.5 text-left"
          >
            <Search className="h-3.5 w-3.5 flex-none" />
            <span className="min-w-0 flex-1 truncate">Find</span>
            <span
              className="text-[length:var(--nx-fs-xs)]"
              title={
                findKey === "Ctrl K"
                  ? "Ctrl K finds, except in the terminal: there it's the shell's"
                  : undefined
              }
            >
              {findKey}
            </span>
          </button>
        )}
      </div>

      {mac && !newOpen && waiting[0] && (
        <div className="flex-none px-2 pb-2">
          <PinnedNeedsYou
            session={waiting[0]}
            onOpen={() => onOpenSession(waiting[0])}
          />
        </div>
      )}
      <SimChatSign variant="row" className="px-2 pb-2" />

      <nav
        aria-label="Places and sessions"
        className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pb-3"
      >
        {!newOpen &&
          places.flatMap((place) => {
            const Icon = columnIcon(place.icon);
            const current = page?.kind === place.page;
            const item = (
              <button
                key={place.id}
                type="button"
                onClick={() => openPlace(place)}
                aria-current={current ? "page" : undefined}
                className="nx-row flex-none"
              >
                <Icon aria-hidden className="h-4 w-4 flex-none" />
                <span className="min-w-0 flex-1 truncate">{place.label}</span>
                {placeCount(place)}
              </button>
            );
            return place.id === beforeProjects ? [item, projectsItem] : [item];
          })}

        {(pinnedHere.length > 0 || pinnedThere.length > 0) && (
          <div
            role="group"
            aria-label="Pinned"
            className="flex flex-none flex-col gap-px"
          >
            <GroupLabel name="Pinned" />
            {pinnedHere.map(row)}
            {pinnedThere.map((r) =>
              otherRow(
                {
                  key: `pin:${r.key}`,
                  markKey: r.key,
                  status: r.status,
                  title: displayTitle(r.session, {}).title,
                  state:
                    r.status === "running"
                      ? "work"
                      : r.status === "waiting" &&
                          !attention.quiet(r.key, r.status)
                        ? "needs"
                        : "idle",
                  open: () => openOnMachine(r.tag, { session: r.session.id }),
                  where: r.tag.name,
                },
                r.tag.name
              )
            )}
          </div>
        )}

        {section && (
          <div
            role="group"
            aria-label={section.title}
            className="flex flex-none flex-col gap-px"
          >
            <GroupLabel name={section.title} />
            {section.projects.map((project) => {
              const c = projectSessions[project.id];
              const Glyph = section.pinned ? Pin : Folder;
              const spoken = [
                project.name,
                c?.open
                  ? `${c.open} open session${c.open === 1 ? "" : "s"}`
                  : "no open sessions",
                ...(c?.needs
                  ? [`${c.needs} need${c.needs === 1 ? "s" : ""} you`]
                  : []),
              ].join(", ");
              return (
                <button
                  key={project.id}
                  type="button"
                  onClick={() =>
                    openPage({ kind: "project", projectId: project.id })
                  }
                  aria-current={
                    project.id === openProjectId ? "page" : undefined
                  }
                  aria-label={spoken}
                  className="nx-row flex-none"
                >
                  <Glyph aria-hidden className="h-4 w-4 flex-none" />
                  <span className="min-w-0 flex-1 truncate">
                    {project.name}
                  </span>
                  {c?.open ? (
                    <span className={cn("nx-count", c.needs > 0 && "hot")}>
                      {c.open}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}

        {loose.shown.length > 0 && (
          <div className="flex flex-none flex-col gap-px">
            <GroupLabel
              name="No project"
              onOpen={
                noProjectId
                  ? () => openPage({ kind: "project", projectId: noProjectId })
                  : undefined
              }
            />
            {loose.shown.map(row)}
            {loose.more > 0 && noProjectId && (
              <MoreRow
                onClick={() =>
                  openPage({ kind: "project", projectId: noProjectId })
                }
              >
                {moreText(loose.more, hiddenUnread(loose.all, loose.shown))}
              </MoreRow>
            )}
          </div>
        )}

        {otherGroups.map(([name, rows]) => (
          <div key={name} className="flex flex-none flex-col gap-px">
            <GroupLabel name={name} />
            {rows.map((r) => otherRow(r, name))}
          </div>
        ))}
      </nav>

      <MachineFoot />
    </aside>
  );
}
