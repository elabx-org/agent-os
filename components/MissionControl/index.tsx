"use client";

import { useMemo, useRef, type ReactNode } from "react";
import { ChevronLeft, CirclePlay, Hand, MonitorPlay, Plus } from "lucide-react";
import { FoldSplit } from "@/components/FoldSplit";
import { AppLogo } from "@/components/SessionList/SessionListHeader";
import { InboxItem } from "@/components/Inbox";
import { UsagePill, type UsagePillVariant } from "@/components/UsagePill";
import { BackgroundAgents } from "@/components/BackgroundAgents";
import { useLayoutMode, type LayoutMode } from "@/hooks/useLayoutMode";
import { displayTitle } from "@/hooks/useSessionTitles";
import { useSnapshot } from "valtio";
import { openNew } from "@/stores/newSurface";
import { mobileNavStore } from "@/stores/mobileNav";
import type { SessionStatus } from "@/components/views/types";
import type { Session } from "@/lib/db";
import { cn } from "@/lib/utils";
import { nowSubline, nowSublineParts } from "./now-summary";
import {
  DoneTodaySection,
  LimitedSection,
  NeedsSection,
  QuietSection,
  WorkingSection,
} from "./NowSections";
import { SettledSection } from "./SettledSection";
import { SettleToasts, useSettleToastsRoom } from "./SettleToasts";
import { useAutoSettleToasts } from "./useAutoSettleToasts";
import { useNowItems } from "./useNowItems";
import { MachineChip } from "@/components/Machines/MachineChip";
import { TodosEntry } from "@/components/Todos/TodosEntry";
import { NowTodosSection } from "@/components/Todos/NowTodosSection";
import { AutomationsEntry } from "@/components/Automations/AutomationsEntry";
import { NowComingUp } from "@/components/Automations/ComingUp";
import { PullsEntry } from "@/components/Pulls/PullsEntry";
import { placesStore } from "@/stores/places";
import { useOtherMachinesNow } from "@/components/Machines/useOtherMachinesNow";
import {
  lastUsedByProject,
  othersNeedCount,
  othersWorkingCount,
} from "@/lib/machine-now";
import { SimChatSign } from "@/components/Simulator/SimChatSign";

/** The mocks' page padding per posture (Main, E-iPhone, Open-Now) */
/** The Undo toasts' sides: the page's gutters (narrow pages) */
const TOAST_INSET: Record<LayoutMode, string> = {
  phone: "inset-x-4",
  "duo-closed": "left-5 right-2",
  tabletop: "inset-x-4",
  "duo-open": "left-6 right-5",
  book: "left-6 right-5",
  desktop: "left-6 right-5",
};

const PAD: Record<LayoutMode, string> = {
  phone: "px-4 pt-[15px]",
  "duo-closed": "pt-[18px] pr-2 pl-5",
  tabletop: "px-4 pt-4",
  "duo-open": "pt-5 pr-5 pl-6",
  book: "pt-5 pr-5 pl-6",
  desktop: "pt-5 pr-5 pl-6",
};

const PILL: Record<LayoutMode, UsagePillVariant> = {
  phone: "phone",
  "duo-closed": "closed",
  tabletop: "closed",
  "duo-open": "wide",
  book: "wide",
  desktop: "wide",
};

/** The page beside a session: rows, not cards (Open-Now) */
const isWide = (mode: LayoutMode) =>
  mode === "duo-open" || mode === "book" || mode === "desktop";

interface MissionControlProps {
  sessions: Session[];
  sessionStatuses: Record<string, SessionStatus>;
  projectNames: Record<string, string>;
  activeSessionId?: string;
  /** The open session, highlighted where it's listed */
  selectedId?: string;
  onOpenSession: (session: Session) => void;
  /**
   * Back to the session underneath (activeSessionId), where nothing else
   * leads there
   */
  onClose?: () => void;
  /** Labs' Running, where no column or sidebar lists it (a phone's tabs) */
  onRunning?: () => void;
  /** Labs' Runs, where no column or sidebar lists it (a phone's tabs) */
  onRuns?: () => void;
  /** Projects, the column's item: the session list until M1b's page */
  projectsView?: ReactNode;
  /**
   * Labs' New look on the desktop (the Now page): a 46px top bar with the
   * counts in place of the large header, and compact rows
   */
  bar?: boolean;
}

/**
 * The app's home: what needs you, answerable in place, what's working,
 * what's done today, then the quiet projects. New, Projects and Settings
 * are in the column (or the tab bar).
 */
export function MissionControl({
  sessions,
  sessionStatuses,
  projectNames,
  activeSessionId,
  selectedId = activeSessionId,
  onOpenSession,
  onClose,
  onRunning,
  onRuns,
  projectsView,
  bar = false,
}: MissionControlProps) {
  const mode = useLayoutMode();
  const { homeTab } = useSnapshot(mobileNavStore);
  // Labs' Pull requests: the phone's way there from Now
  const pullsHere = useSnapshot(placesStore).pullRequests && mode === "phone";
  // Labs' To-dos: the phone's way there from Now, too
  const todosOn = useSnapshot(placesStore).todos;
  const todosHere = todosOn && mode === "phone";
  // Labs' Automations and goals: and to Automations
  const autosOn = useSnapshot(placesStore).automations;
  const autosHere = autosOn && mode === "phone";
  const wide = isWide(mode);
  const now = useNowItems(sessions, sessionStatuses);
  // The other linked machines' rows, tagged with where they live
  const others = useOtherMachinesNow();
  const lastUsed = useMemo(() => lastUsedByProject(sessions), [sessions]);
  useAutoSettleToasts(
    sessions,
    (session) => displayTitle(session, now.titles).title
  );
  const first = now.waiting[0];
  // The way back names where it goes, not just a chevron on a root page
  const behind = onClose
    ? sessions.find((s) => s.id === activeSessionId)
    : undefined;
  const behindTitle = behind ? displayTitle(behind, now.titles).title : null;
  // The needs count is useNeedsYou's, as on the column badge
  const counts = {
    needs: now.needsCount + othersNeedCount(others),
    working: now.workingCount + othersWorkingCount(others),
    limited: now.limited.length,
    settledToday: now.settled.length,
  };
  const subline = nowSubline(counts);
  const sublineParts = nowSublineParts(counts);

  const sectionProps = {
    now,
    wide,
    projectNames,
    sessionStatuses,
    selectedId,
    onOpenSession,
    others,
  };

  // On a table the list stays above the fold and the base answers the
  // first prompt, the same card as above it, or starts something when
  // nothing waits
  const ref = useRef<HTMLDivElement>(null);
  // While an Undo toast shows, the last rows can scroll clear of it
  const toastRoom = useSettleToastsRoom();
  const toasts = <SettleToasts inset={TOAST_INSET[mode]} fill={!wide} />;
  const list = (cardOnBase: boolean) => (
    // --home-pad-b: on a phone the list scrolls on under the tab bar
    <div
      className={cn(
        "min-h-0 flex-1 overflow-y-auto pb-[calc(1.5rem+var(--home-pad-b,0px))]",
        bar ? "px-4 pt-3" : PAD[mode]
      )}
      data-nx-list={bar ? "now" : undefined}
      style={
        toastRoom
          ? {
              paddingBottom: `calc(${toastRoom}px + 1.5rem + var(--home-pad-b, 0px))`,
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-3.5">
        {!bar &&
          (onClose ||
            onRunning ||
            onRuns ||
            pullsHere ||
            todosHere ||
            autosHere) && (
            <div className="-mb-2 flex min-w-0 flex-wrap items-center justify-end gap-x-2">
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={
                    behindTitle
                      ? `Back to ${behindTitle}`
                      : "Back to the session"
                  }
                  className="text-primary active:bg-accent -ml-2 flex h-11 min-w-0 items-center gap-0.5 rounded-full pr-3 pl-1 text-[15px] font-medium"
                >
                  <ChevronLeft aria-hidden className="h-5 w-5 shrink-0" />
                  <span className="truncate">{behindTitle ?? "Session"}</span>
                </button>
              )}
              {onRunning && (
                <button
                  type="button"
                  onClick={onRunning}
                  className="text-muted-foreground active:bg-accent -mr-2 ml-auto flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-[15px] font-medium"
                >
                  <MonitorPlay aria-hidden className="h-[18px] w-[18px]" />
                  Running
                </button>
              )}
              {onRuns && (
                <button
                  type="button"
                  onClick={onRuns}
                  className={cn(
                    "text-muted-foreground active:bg-accent -mr-2 flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-[15px] font-medium",
                    // Running's -mr-2 would pull it over this one
                    onRunning ? "ml-2" : "ml-auto"
                  )}
                >
                  <CirclePlay aria-hidden className="h-[18px] w-[18px]" />
                  Runs
                </button>
              )}
              {pullsHere && <PullsEntry after={!!(onRunning || onRuns)} />}
              {todosHere && (
                <TodosEntry
                  after={!!(onRunning || onRuns || pullsHere)}
                  iconOnly={!!(onRunning || onRuns || pullsHere || autosHere)}
                />
              )}
              {autosHere && (
                <AutomationsEntry
                  after={!!(onRunning || onRuns || pullsHere || todosHere)}
                  iconOnly={!!(onRunning || onRuns || pullsHere || todosHere)}
                />
              )}
            </div>
          )}
        {!bar && (
          <header className="flex items-end justify-between gap-3">
            <div className="min-w-0">
              <div className="mb-1 flex min-w-0 items-center gap-2.5">
                <p className="text-primary flex items-center gap-1.5 text-[15px] font-semibold">
                  <AppLogo className="h-5 w-5 shrink-0" />
                  AgentOS
                </p>
                {/* On a linked machine: which, and the way back */}
                <MachineChip home />
              </div>
              <h1 className="t-large">Now</h1>
              {/* One line: a count that doesn't fit wraps out of sight, so
                the line drops whole counts from the end, never cuts a word;
                beside the taller limited pill it is 14px (N-Limited) */}
              <p
                className={cn(
                  "text-muted-foreground mt-1 flex flex-wrap overflow-hidden",
                  counts.limited > 0
                    ? "h-5 text-[14px] leading-5"
                    : "h-[22px] text-[15px] leading-[22px]"
                )}
              >
                {sublineParts.length === 0 ? (
                  <span className="truncate">{subline}</span>
                ) : (
                  <span className="sr-only">{subline}</span>
                )}
                {sublineParts.length > 0 &&
                  sublineParts.map((part, i) => (
                    <span
                      key={part}
                      aria-hidden
                      className={cn(
                        "whitespace-nowrap",
                        i === 0 && "max-w-full min-w-0 truncate"
                      )}
                    >
                      {i ? `\u00a0· ${part}` : part}
                    </span>
                  ))}
              </p>
            </div>
            <UsagePill
              variant={PILL[mode]}
              session={sessions.find((s) => s.id === activeSessionId)}
            />
          </header>
        )}

        <SimChatSign variant="card" />
        <NeedsSection {...sectionProps} skipFirst={cardOnBase} />
        <LimitedSection {...sectionProps} />
        <WorkingSection {...sectionProps} />
        {/* Labs' To-dos: waiting for you, overdue, in progress */}
        {todosOn && (
          <NowTodosSection
            sessions={sessions}
            sessionStatuses={sessionStatuses}
            onOpenSession={onOpenSession}
            wide={wide}
          />
        )}
        {counts.needs === 0 &&
          counts.working === 0 &&
          now.limited.length === 0 && (
            <div className="px-1 py-2">
              <p className="font-medium">Nothing running</p>
              <p className="text-muted-foreground text-sm">
                {now.quiet.length +
                now.loose.length +
                others.quiet.length +
                others.loose.length
                  ? "Start a session, or pick up one below."
                  : "Start a session."}
              </p>
            </div>
          )}
        {/* Labs' Automations: the next few scheduled runs */}
        {autosOn && <NowComingUp wide={wide} />}
        <SettledSection {...sectionProps} />
        <DoneTodaySection {...sectionProps} />
        <QuietSection {...sectionProps} lastUsed={lastUsed} />

        {/* Agents outside every project, once they've stopped working:
            listed nowhere else, so open and remove them from here */}
        {now.elsewhere.length > 0 && (
          <BackgroundAgents agents={now.elsewhere} title="Other agents" />
        )}
      </div>
    </div>
  );

  // Projects draws its own title, padding and (in the iOS app before it
  // takes the column) its way back
  if (homeTab === "projects" && projectsView)
    return (
      <div
        className={cn(
          "relative flex h-full min-h-0 flex-col",
          wide ? "bg-page" : "bg-background"
        )}
      >
        {projectsView}
        {toasts}
      </div>
    );

  return (
    <div
      ref={ref}
      className={cn(
        "relative flex h-full min-h-0 flex-col",
        wide ? "bg-page" : "bg-background"
      )}
    >
      {bar && (
        <NowBar
          needs={counts.needs}
          working={counts.working}
          session={sessions.find((s) => s.id === activeSessionId)}
        />
      )}
      <FoldSplit
        el={ref}
        className="flex-1"
        top={list(true)}
        base={
          <TableBase>
            {first && (
              <InboxItem
                as="div"
                variant="card"
                session={first}
                projectName={
                  first.project_id ? projectNames[first.project_id] : undefined
                }
                title={displayTitle(first, now.titles).title}
                onOpen={() => onOpenSession(first)}
              />
            )}
          </TableBase>
        }
      >
        {list(false)}
      </FoldSplit>
      {toasts}
    </div>
  );
}

/** Today, as the Now page's bar says it: "Wednesday 2 December" */
function today(): string {
  return new Date().toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

/**
 * The Now page's top bar on the desktop (Labs' New look): the title, the
 * date, what needs you and what's working as chips (a shape and a colour),
 * then the usage and New
 */
function NowBar({
  needs,
  working,
  session,
}: {
  needs: number;
  working: number;
  /** The chat in view: the usage pill shows its AI account (Labs') */
  session?: Session;
}) {
  return (
    <div className="border-nx-ln flex h-[var(--nx-topbar)] flex-none items-center gap-2.5 overflow-hidden border-b px-4 whitespace-nowrap">
      <h1 className="text-[0.875rem] font-semibold">Now</h1>
      <span className="text-nx-t3 min-w-0 truncate text-[length:var(--nx-fs)]">
        {today()}
      </span>
      {needs > 0 && (
        <span className="bg-nx-warn-bg text-nx-warn inline-flex h-[22px] flex-none items-center gap-1.5 rounded-full px-2 text-[length:var(--nx-fs-sm)] font-medium">
          <Hand aria-hidden className="h-3 w-3" />
          {needs === 1 ? "1 needs you" : `${needs} need you`}
        </span>
      )}
      {working > 0 && (
        <span className="bg-nx-run-bg text-nx-run inline-flex h-[22px] flex-none items-center gap-1.5 rounded-full px-2 text-[length:var(--nx-fs-sm)] font-medium">
          <span
            aria-hidden
            className="border-nx-run-bg border-t-nx-run inline-block h-2.5 w-2.5 rounded-full border-[1.5px] motion-safe:animate-spin"
          />
          {working} working
        </span>
      )}
      <span className="min-w-0 flex-1" />
      <UsagePill variant="wide" className="flex-none" session={session} />
      <button
        type="button"
        onClick={() => openNew()}
        className="border-nx-ln bg-nx-b3 hover:bg-nx-b4 inline-flex h-[var(--nx-btn)] flex-none items-center gap-1.5 rounded-full border px-3 text-[length:var(--nx-fs)] font-medium"
      >
        <Plus aria-hidden className="h-3.5 w-3.5" />
        New session
      </button>
    </div>
  );
}

/** The home's base on a table: what it's given, else New and the usage */
function TableBase({ children }: { children?: ReactNode }) {
  return (
    // Pushed down to the thumbs, but scrolls from its top if it's taller
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
      <div className="mt-auto flex flex-col gap-3">
        {children || (
          <>
            <div className="flex justify-center">
              <UsagePill />
            </div>
            <button
              type="button"
              onClick={() => openNew()}
              className="pill pill-primary w-full shrink-0 active:opacity-80"
            >
              <Plus className="h-4 w-4" />
              New session
            </button>
          </>
        )}
      </div>
    </div>
  );
}
