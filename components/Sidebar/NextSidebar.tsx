"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useSnapshot } from "valtio";
import {
  ChevronDown,
  Laptop,
  Plus,
  Search,
  Server,
  Settings,
} from "lucide-react";
import { AppLogo } from "@/components/SessionList/SessionListHeader";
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
import { useNeedsYou } from "@/hooks/useNeedsYou";
import { displayTitle, useListTitles } from "@/hooks/useSessionTitles";
import { isMacLike } from "@/hooks/useViewShortcuts";
import { useMacApp } from "@/hooks/useMacHost";
import { switchMachine } from "@/lib/client/machine";
import { runNav } from "@/lib/nav-actions";
import { isLimitShown } from "@/lib/limits/types";
import { withoutPaused } from "@/lib/paused";
import { placesFor, type Place } from "@/lib/places";
import { openPlace } from "@/lib/places-open";
import { serverNameOr } from "@/lib/server-name";
import { cn } from "@/lib/utils";
import { mobileNavStore } from "@/stores/mobileNav";
import { newSurfaceStore } from "@/stores/newSurface";
import { placesStore } from "@/stores/places";
import { runningStore } from "@/stores/running";
import { openPage, workspacePageStore } from "@/stores/workspacePage";
import { PinnedNeedsYou, type DesktopSidebarProps } from "./DesktopSidebar";
import {
  SIDEBAR_LOOSE,
  groupSessions,
  looseSessions,
  nextSidebarProjects,
  shortAge,
  sidebarProjects,
} from "./model";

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

function SessionRow({
  session,
  title,
  state,
  selected,
  onOpen,
}: {
  session: Session;
  title: string;
  state: RowState;
  selected: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={selected ? "true" : undefined}
      aria-label={`${title}, ${STATE_WORD[state]}`}
      className="nx-row flex-none"
    >
      <span className="grid w-4 flex-none place-items-center">
        <StateMark state={state} />
      </span>
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {state === "needs" ? (
        <span className="nx-count hot">Needs you</span>
      ) : state === "limited" ? (
        <span className="nx-count">Limited</span>
      ) : (
        <span className="nx-count">{shortAge(session.updated_at)}</span>
      )}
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
  const mac = useMacApp();
  // The server renders the Mac's; others see their own once mounted
  const [findKey, setFindKey] = useState("⌘K");
  useEffect(() => {
    if (!isMacLike()) setFindKey("Ctrl K");
  }, []);

  const active = useMemo(() => withoutPaused(sessions), [sessions]);
  const { waiting } = useNeedsYou(active, sessionStatuses);
  const waitingIds = useMemo(
    () => new Set(waiting.map((s) => s.id)),
    [waiting]
  );
  const others = useOtherMachinesNow();
  const needsCount =
    waiting.length + others.needs.length + others.blocked.length;

  const listed = useMemo(
    () => sidebarProjects(projects, active, sessionStatuses),
    [projects, active, sessionStatuses]
  );
  const groups = useMemo(() => {
    const busy = new Set(
      active
        .filter(
          (s) =>
            s.project_id &&
            (waitingIds.has(s.id) ||
              sessionStatuses[s.id]?.status === "running")
        )
        .map((s) => s.project_id!)
    );
    const { shown, more } = nextSidebarProjects(listed, busy);
    return {
      more,
      shown: shown.map(({ project }) => ({
        project,
        ...groupSessions(
          active.filter((s) => s.project_id === project.id),
          sessionStatuses
        ),
      })),
    };
  }, [listed, active, sessionStatuses, waitingIds]);
  const loose = useMemo(() => {
    const all = looseSessions(active, projects, sessionStatuses, new Set());
    return groupSessions(all, sessionStatuses, SIDEBAR_LOOSE);
  }, [active, projects, sessionStatuses]);
  const noProjectId = projects.find((p) => p.is_uncategorized)?.id;

  const rowSessions = useMemo(
    () => [...groups.shown.flatMap((g) => g.shown), ...loose.shown],
    [groups, loose]
  );
  const titles = useListTitles(rowSessions);

  // The other machines' rows, by machine
  const otherGroups = useMemo(() => {
    const byName = new Map<
      string,
      { key: string; title: string; state: RowState; open: () => void }[]
    >();
    const add = (
      name: string,
      row: { key: string; title: string; state: RowState; open: () => void }
    ) => byName.set(name, [...(byName.get(name) ?? []), row]);
    for (const [items, state] of [
      [others.needs, "needs"],
      [others.working, "work"],
    ] as const)
      for (const item of items)
        add(item.tag.name, {
          key: `${item.tag.target}:${item.session.id}`,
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
  const places = placesFor({ runs, running, runners }, "sidebar");
  const placeCount = (place: Place): ReactNode => {
    if (place.id === "now")
      return needsCount > 0 ? (
        <span className="nx-count hot" aria-label={`${needsCount} need you`}>
          {needsCount}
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
      selected={s.id === selectedId}
      onOpen={() => onOpenSession(s)}
    />
  );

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

      <nav
        aria-label="Places and sessions"
        className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pb-3"
      >
        {!newOpen &&
          places.map((place) => {
            const Icon = columnIcon(place.icon);
            const current = page?.kind === place.page;
            return (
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
          })}

        {groups.shown.map(({ project, shown, more }) => (
          <div key={project.id} className="flex flex-none flex-col gap-px">
            <GroupLabel
              name={project.name}
              current={project.id === openProjectId}
              onOpen={() =>
                openPage({ kind: "project", projectId: project.id })
              }
              onNew={
                newOpen
                  ? undefined
                  : () => view.handleNewSessionInProject(project.id)
              }
            />
            {shown.map(row)}
            {/* An empty project says so, so the next row isn't read as its own */}
            {shown.length === 0 && (
              <div className="nx-row text-nx-t3 pointer-events-none flex-none">
                <span className="w-4 flex-none" />
                <span className="min-w-0 flex-1 truncate">No sessions</span>
              </div>
            )}
            {more > 0 && (
              <MoreRow
                onClick={() =>
                  openPage({ kind: "project", projectId: project.id })
                }
              >
                {more} more
              </MoreRow>
            )}
          </div>
        ))}
        {!newOpen && groups.more > 0 && (
          <MoreRow onClick={() => runNav("projects")}>
            {groups.more === 1
              ? "1 more project"
              : `${groups.more} more projects`}
          </MoreRow>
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
                {loose.more} more
              </MoreRow>
            )}
          </div>
        )}

        {otherGroups.map(([name, rows]) => (
          <div key={name} className="flex flex-none flex-col gap-px">
            <GroupLabel name={name} />
            {rows.map((r) => (
              <button
                key={r.key}
                type="button"
                onClick={r.open}
                aria-label={`${r.title}, ${STATE_WORD[r.state]}, on ${name}`}
                className="nx-row flex-none"
              >
                <span className="grid w-4 flex-none place-items-center">
                  <StateMark state={r.state} />
                </span>
                <span className="min-w-0 flex-1 truncate">{r.title}</span>
                {r.state === "needs" && (
                  <span className="nx-count hot">Needs you</span>
                )}
              </button>
            ))}
          </div>
        ))}
      </nav>

      <MachineFoot />
    </aside>
  );
}
