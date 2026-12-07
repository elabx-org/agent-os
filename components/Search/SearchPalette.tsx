"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import {
  Asterisk,
  Bell,
  Columns2,
  Contrast,
  FileText,
  FlaskConical,
  Folder,
  GitBranch,
  Globe,
  Keyboard,
  Laptop,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Monitor,
  Moon,
  PanelRight,
  Play,
  Plus,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Smartphone,
  SquareSlash,
  SquareSplitHorizontal,
  Sun,
  Terminal,
  Undo2,
  Video,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useTheme } from "next-themes";
import type { Session } from "@/lib/db";
import { cn } from "@/lib/utils";
import { termRanges } from "@/lib/search/highlight";
import {
  MIN_QUERY,
  type SearchCommand,
  type SearchFileHit,
  type SearchMessageHit,
  type SearchSessionHit,
} from "@/lib/search/types";
import { STATE_WORD, sessionState, shortAge } from "@/lib/agent-state";
import { Avatar, agentAvatar, agentName } from "@/components/a/Avatar";
import { StateDot } from "@/components/a/StateDot";
import type { SessionStatus } from "@/components/views/types";
import { isMacLike } from "@/hooks/useViewShortcuts";
import { useProjectsQuery } from "@/data/projects";
import { statusKeys } from "@/data/sessions/keys";
import { useSearch } from "@/data/search";
import { searchQueryStore } from "@/stores/searchActions";
import { useSnapshot } from "valtio";
import { columnIcon } from "@/components/ControlColumn/icons";
import { placeById, placesFor, type PlaceId } from "@/lib/places";
import { placesStore } from "@/stores/places";
import { runningStore } from "@/stores/running";
import { machineKeys, type MachinesResponse } from "@/data/machines";
import { tabMachine } from "@/lib/client/machine";
import { serverNameOr } from "@/lib/server-name";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { useSyncedLook } from "@/hooks/useSyncedLook";
import { splitOffered } from "@/lib/split";
import { splitStore } from "@/stores/split";
import { dockStore } from "@/stores/dock";
import { focusStore } from "@/stores/focus";
import { macHostStore } from "@/stores/macHost";
import { mobileNavStore } from "@/stores/mobileNav";
import { settingsPageStore } from "@/stores/settingsPage";
import { inspectorShown, isMacApp } from "@/lib/mac-host";
import { sessionActionsStore } from "@/stores/sessionActions";
import { UnreadDot, useRowMarks } from "@/components/Attention/RowMarks";
import { attentionKey } from "@/data/attention";
import {
  paletteItems,
  settingsSections,
  type AppearanceMode,
  type PaletteItem,
} from "@/lib/palette-actions";
import { Highlight } from "./Highlight";
import { useOpenSearchResult } from "./useOpenSearchResult";
import {
  FindFeeds,
  NO_FEEDS,
  useAnyFindSource,
  type FindFeedResult,
} from "./FindFeeds";
import { FindRowView, MoreRow } from "./FindRows";
import {
  FIND_LABEL,
  findGroups,
  machineCountLine,
  type FindSource,
} from "./find-sources";
import {
  EMPTY_SECTIONS,
  FILTER_LABEL,
  itemResults,
  moveSelection,
  nextFilter,
  paletteRows,
  sectionOrder,
  paletteSections,
  placeResults,
  recentSessionHits,
  resultKey,
  resultRowCount,
  resultsCurrent,
  withFindGroups,
  type PaletteFilter,
  type PaletteSections,
} from "./palette-model";
import type { SearchResult, SearchSurfaceProps } from "./types";

/**
 * Desktop ⌘K palette (D-Search): input with result count and esc, sections
 * Sessions, Messages, Actions · <session>, Files, Commands; ↑↓ move, ↵ open,
 * ⌘↵ open beside, tab cycles the filter. With nothing typed it's the quick
 * switcher: the recent sessions.
 */
export function SearchPalette(props: SearchSurfaceProps) {
  const { open, onOpenChange } = props;
  // Content unmounts once closed, so the body starts fresh on each open
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/40 dark:bg-black/60" />
        <DialogPrimitive.Content
          aria-label="Search everything"
          className={cn(
            "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-[0.98] data-[state=open]:zoom-in-[0.98]",
            "fixed top-[104px] left-1/2 z-50 flex max-h-[calc(100dvh-136px)] w-[680px] max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col overflow-hidden",
            "rounded-[20px] border border-[var(--glass-border)] bg-[var(--sheet)] shadow-[0_30px_80px_rgba(0,0,0,0.25)] outline-none dark:shadow-[0_30px_80px_rgba(0,0,0,0.7)]",
            // New look on the desktop: desk sizes on the popover grey
            "nx-desk:border-border nx-desk:bg-popover nx-desk:top-[12vh] nx-desk:max-h-[76vh] nx-desk:w-[40rem] nx-desk:rounded-[12px]"
          )}
        >
          <DialogPrimitive.Title className="sr-only">
            Search everything
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            Find sessions, messages, files and commands
          </DialogPrimitive.Description>
          <PaletteBody {...props} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** The mocks' .kc keycap */
function Keycap({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <kbd
      className={cn(
        "border-foreground/10 text-foreground/85 bg-foreground/[0.08] inline-flex h-[22px] min-w-[22px] flex-none items-center justify-center rounded-md border px-1.5 font-mono text-[11px] font-normal",
        "nx:font-sans nx-desk:h-5 nx-desk:min-w-5 nx-desk:bg-nx-b3 nx-desk:border-transparent nx-desk:text-[11px]",
        className
      )}
    >
      {children}
    </kbd>
  );
}

/** The mocks' .oi: a small icon tile in front of a row */
function IconTile({
  icon: Icon,
  accent,
}: {
  icon: LucideIcon;
  accent?: boolean;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-[30px] w-[30px] flex-none items-center justify-center rounded-[9px] bg-[var(--sheet-fill)]",
        "nx-desk:h-6 nx-desk:w-6 nx-desk:bg-transparent",
        accent
          ? "text-[#6D28D9] dark:text-[#C4B5FD]"
          : "text-foreground/75 nx-desk:text-[color:var(--nx-t2)]"
      )}
    >
      <Icon className="h-4 w-4" />
    </span>
  );
}

interface Section {
  key: keyof PaletteSections;
  label: string;
  rows: SearchResult[];
}

function PaletteBody(props: SearchSurfaceProps) {
  const { sessions, currentSessionId } = props;
  const [query, setQuery] = useState(() => searchQueryStore.query);
  const [filter, setFilter] = useState<PaletteFilter>("all");
  const [index, setIndex] = useState(0);
  // New look: projects, Settings and actions, from NextItems below
  const [items, setItems] = useState<PaletteItem[]>([]);
  const [setAppearance, setAppearanceFn] =
    useState<(mode: AppearanceMode) => void>();
  const onAppearance = useCallback(
    (fn: (mode: AppearanceMode) => void) => setAppearanceFn(() => fn),
    []
  );
  const openResult = useOpenSearchResult(props, setAppearance);
  // Runs, pull requests, to-dos, automations, pipelines and other
  // machines' chats (FindFeeds), each behind its own switch
  const anyFind = useAnyFindSource();
  const [feeds, setFeeds] = useState<FindFeedResult>(NO_FEEDS);
  const [expanded, setExpanded] = useState<ReadonlySet<FindSource>>(
    () => new Set()
  );
  const mac = isMacLike();
  useEffect(() => {
    searchQueryStore.query = query;
  }, [query]);

  const { data: projects } = useProjectsQuery();
  const projectNames = useMemo(
    () => Object.fromEntries((projects ?? []).map((p) => [p.id, p.name])),
    [projects]
  );
  // The sidebar's statuses, from the cache the page keeps polling
  const { data: statusData } = useQuery<{
    statuses: Record<string, SessionStatus>;
  }>({ queryKey: statusKeys.all, enabled: false });
  const statuses = statusData?.statuses;
  const sessionsById = useMemo(
    () => new Map(sessions.map((s) => [s.id, s])),
    [sessions]
  );

  const current = currentSessionId
    ? sessionsById.get(currentSessionId)
    : undefined;
  const q = query.trim();
  const searching = q.length >= MIN_QUERY;
  const search = useSearch(
    {
      q: query,
      sessionId: currentSessionId,
      projectId: current?.project_id ?? undefined,
    },
    true
  );
  // Placeholder data outlives a cleared query: only while searching
  const data = searching ? search.data : undefined;
  const messagesEnabled = search.data?.messagesEnabled ?? true;
  const shownFilter: PaletteFilter =
    filter === "messages" && !messagesEnabled ? "all" : filter;
  const groups = useMemo(
    () =>
      searching && shownFilter === "all"
        ? findGroups(feeds.matches, feeds.on, expanded)
        : [],
    [searching, shownFilter, feeds, expanded]
  );
  const loading =
    searching &&
    ((!search.isError &&
      (search.isFetching || search.isPlaceholderData || !data)) ||
      feeds.loading);

  // "Go to": the places the query names, with Labs' New look or Runs on
  const { newLook, runs } = useSnapshot(placesStore);
  const { pullRequests, todos, automations } = useSnapshot(placesStore);
  // Labs' Coordinator chats' Library, in the new look
  const library = useSnapshot(placesStore).coordinator && newLook;
  const { enabled: running, runners } = useSnapshot(runningStore);
  const places = useMemo(
    () =>
      shownFilter === "all"
        ? placeResults(
            q,
            placesFor(
              {
                runs,
                running,
                runners,
                pullRequests,
                todos,
                automations,
                library,
              },
              "palette"
            ),
            newLook || runs || pullRequests || todos || automations
          )
        : [],
    [
      q,
      shownFilter,
      newLook,
      runs,
      running,
      runners,
      pullRequests,
      todos,
      automations,
      library,
    ]
  );
  // New look's rows: only under All, and nothing at all with it off
  const own = useMemo(
    () => itemResults(q, items, newLook && shownFilter === "all"),
    [q, items, newLook, shownFilter]
  );
  const sections = useMemo<PaletteSections>(() => {
    const goto = [...places, ...own.goto];
    // An action named by its own words goes first only when no place
    // ("Go to") is named too
    const appsFirst = own.appsFirst && places.length === 0;
    if (searching)
      return withFindGroups(
        {
          ...paletteSections(data, shownFilter),
          places: goto,
          projects: own.projects,
          apps: own.apps,
          appsFirst,
        },
        groups,
        shownFilter
      );
    if (shownFilter !== "all" && shownFilter !== "sessions")
      return EMPTY_SECTIONS;
    return {
      ...EMPTY_SECTIONS,
      places: goto,
      projects: own.projects,
      apps: own.apps,
      appsFirst,
      sessions: recentSessionHits(sessions, projectNames, q).map((hit) => ({
        kind: "session",
        hit,
      })),
    };
  }, [
    searching,
    data,
    shownFilter,
    sessions,
    projectNames,
    q,
    places,
    own,
    groups,
  ]);
  const rows = useMemo(() => paletteRows(sections), [sections]);
  const resultTotal = resultRowCount(rows);
  const fromMachines = useMemo(
    () =>
      machineCountLine(
        resultTotal,
        groups,
        tabMachine() ?? "hub",
        resultTotal - groups.reduce((n, g) => n + g.rows.length, 0)
      ),
    [resultTotal, groups]
  );
  const selected = Math.min(index, Math.max(0, rows.length - 1));

  const sectionList: Section[] = [
    {
      key: "sessions",
      label: searching ? "Sessions" : "Recent sessions",
      rows: sections.sessions,
    },
    { key: "projects", label: "Projects", rows: sections.projects },
    { key: "places", label: "Go to", rows: sections.places },
    { key: "messages", label: "Messages", rows: sections.messages },
    {
      key: "actions",
      label: data?.sessionName ? `Actions · ${data.sessionName}` : "Actions",
      rows: sections.actions,
    },
    { key: "files", label: "Files", rows: sections.files },
    { key: "commands", label: "Commands", rows: sections.commands },
    { key: "apps", label: "Actions", rows: sections.apps },
    ...(Object.keys(FIND_LABEL) as FindSource[]).map((key) => ({
      key,
      label: FIND_LABEL[key],
      rows: sections[key],
    })),
  ];
  // In the order the rows run, so ↑ and ↓ follow what's on screen
  const list = sectionOrder(sections).map(
    (key) => sectionList.find((x) => x.key === key)!
  );

  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  useEffect(() => {
    rowRefs.current[selected]?.scrollIntoView({ block: "nearest" });
  }, [selected, rows]);

  const pick = (
    result: SearchResult | undefined,
    beside: boolean,
    fromKeyboard = false
  ) => {
    // "Show all": the group's other rows, here
    if (result?.kind === "more") {
      setExpanded((prev) => new Set(prev).add(result.source));
      return;
    }
    if (result) openResult(result, { beside, fromKeyboard });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp":
        e.preventDefault();
        setIndex(
          moveSelection(selected, e.key === "ArrowDown" ? 1 : -1, rows.length)
        );
        break;
      case "Enter":
        e.preventDefault();
        // Rows of the previous query stay up while the next one loads:
        // Enter waits for the current ones
        if (searching && !resultsCurrent(data, q, search.isPlaceholderData))
          break;
        pick(rows[selected], e.metaKey || e.ctrlKey, true);
        break;
      case "Tab":
        e.preventDefault();
        setFilter(
          nextFilter(shownFilter, e.shiftKey ? -1 : 1, messagesEnabled)
        );
        setIndex(0);
        break;
    }
  };

  const age = (value: string) => shortAge(value);
  let at = 0;

  return (
    <>
      {searching && anyFind && <FindFeeds query={q} onResult={setFeeds} />}
      {newLook && (
        <NextItems
          projects={projects}
          currentSessionId={currentSessionId}
          onItems={setItems}
          onAppearance={onAppearance}
        />
      )}
      <div className="nx-desk:h-12 nx-desk:gap-2.5 nx-desk:px-4 flex h-[60px] flex-none items-center gap-3 border-b border-[var(--hair)] px-5">
        <Search
          aria-hidden
          className="text-muted-foreground nx-desk:h-4 nx-desk:w-4 h-5 w-5 flex-none"
        />
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
            setExpanded(new Set());
          }}
          onKeyDown={onKeyDown}
          // The last query comes back selected: typing starts a new one
          onFocus={(e) => e.currentTarget.select()}
          placeholder="Search sessions, messages, files"
          aria-label="Search everything"
          role="combobox"
          aria-expanded
          aria-controls="search-palette-list"
          aria-activedescendant={
            rows.length ? `search-palette-opt-${selected}` : undefined
          }
          autoComplete="off"
          spellCheck={false}
          className="placeholder:text-muted-foreground nx-desk:text-[15px] min-w-0 flex-1 bg-transparent text-[17px] outline-none"
        />
        {loading && (
          <Loader2
            aria-label="Searching"
            className="text-muted-foreground h-4 w-4 flex-none animate-spin"
          />
        )}
        {searching && data && (
          <span
            data-find="count"
            className="text-muted-foreground nx-desk:text-xs flex-none text-[13px] tabular-nums"
          >
            {fromMachines ??
              `${resultTotal} ${resultTotal === 1 ? "result" : "results"}`}
          </span>
        )}
        <button
          type="button"
          tabIndex={-1}
          onClick={() => props.onOpenChange(false)}
          aria-label="Close"
          className="flex-none"
        >
          <Keycap>esc</Keycap>
        </button>
      </div>

      <div
        id="search-palette-list"
        role="listbox"
        aria-label="Results"
        className="min-h-0 flex-1 overflow-y-auto pb-2"
      >
        {list.map((section) => {
          if (!section.rows.length) return null;
          return (
            <div
              key={section.key}
              role="group"
              aria-label={section.label}
              data-find-group={section.key}
            >
              <div className="text-muted-foreground nx-desk:px-4 nx-desk:pt-2.5 nx-desk:pb-1 nx-desk:text-[11px] px-5 pt-3 pb-1.5 text-xs font-semibold">
                {section.label}
              </div>
              {section.rows.map((result) => {
                const i = at++;
                const isSel = i === selected;
                const two = result.kind === "message";
                return (
                  <div
                    key={resultKey(result)}
                    id={`search-palette-opt-${i}`}
                    ref={(el) => {
                      rowRefs.current[i] = el;
                    }}
                    role="option"
                    aria-selected={isSel}
                    onMouseMove={() => {
                      if (index !== i) setIndex(i);
                    }}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => pick(result, e.metaKey || e.ctrlKey)}
                    className={cn(
                      "mx-2 flex cursor-pointer items-center gap-3 rounded-xl px-3 text-sm",
                      "nx-desk:mx-1.5 nx-desk:gap-2.5 nx-desk:rounded-lg nx-desk:px-2.5 nx-desk:text-[13px]",
                      two
                        ? "nx-desk:min-h-11 min-h-14 py-1.5"
                        : "nx-desk:min-h-[2.125rem] min-h-12",
                      isSel && "bg-primary/[0.22] nx:bg-nx-b3"
                    )}
                  >
                    <ResultRow
                      result={result}
                      query={q}
                      selected={isSel}
                      session={
                        result.kind === "session"
                          ? sessionsById.get(result.hit.id)
                          : undefined
                      }
                      status={
                        result.kind === "session"
                          ? statuses?.[result.hit.id]?.status
                          : undefined
                      }
                      age={age}
                    />
                  </div>
                );
              })}
            </div>
          );
        })}
        {searching && feeds.notes.length > 0 && (
          <div
            data-find="notes"
            className="text-muted-foreground nx-desk:px-4 px-5 pt-2 text-[13px]"
          >
            {feeds.notes.map((n) => (
              <p key={n}>{n}</p>
            ))}
          </div>
        )}
        {searching && !loading && rows.length === 0 && (
          <div className="text-muted-foreground px-5 py-10 text-center text-sm">
            {search.isError
              ? (search.error as Error)?.message || "Search failed"
              : `No results for “${q}”`}
          </div>
        )}
        {!searching && rows.length === 0 && (
          <div className="text-muted-foreground px-5 py-10 text-center text-sm">
            {sessions.length ? `No sessions match “${q}”` : "No sessions yet"}
          </div>
        )}
      </div>

      <div className="text-muted-foreground nx-desk:h-9 nx-desk:gap-4 nx-desk:bg-sidebar-background nx-desk:px-4 nx-desk:text-xs flex h-12 flex-none items-center gap-[18px] border-t border-[var(--hair)] bg-[var(--sheet-fill)] px-5 text-[13px]">
        <span className="flex items-center gap-1.5">
          <Keycap>↑</Keycap>
          <Keycap>↓</Keycap>
          Move
        </span>
        <span className="flex items-center gap-1.5">
          <Keycap>↵</Keycap>
          Open
        </span>
        <span className="flex items-center gap-1.5">
          <Keycap>{mac ? "⌘" : "Ctrl"}</Keycap>
          <Keycap>↵</Keycap>
          Open beside
        </span>
        <button
          type="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setFilter(nextFilter(shownFilter, 1, messagesEnabled));
            setIndex(0);
          }}
          className="ml-auto flex items-center gap-1.5"
        >
          <Keycap>tab</Keycap>
          Filter: {FILTER_LABEL[shownFilter]}
        </button>
      </div>
    </>
  );
}

function ResultRow({
  result,
  query,
  selected,
  session,
  status,
  age,
}: {
  result: SearchResult;
  query: string;
  selected: boolean;
  session: Session | undefined;
  status: string | undefined;
  age: (value: string) => string;
}) {
  switch (result.kind) {
    case "session":
      return (
        <SessionRow
          hit={result.hit}
          selected={selected}
          session={session}
          status={status}
          age={age}
        />
      );
    case "message":
      return <MessageRow hit={result.hit} age={age} />;
    case "file":
      return <FileRow hit={result.hit} />;
    case "command":
      return <CommandRow hit={result.hit} query={query} />;
    case "place":
      return <PlaceRow placeId={result.placeId} label={result.label} />;
    case "item":
      return <ItemRow item={result.item} selected={selected} />;
    case "find":
      return <FindRowView row={result.row} query={query} selected={selected} />;
    case "more":
      return <MoreRow more={result.more} />;
  }
}

function SessionRow({
  hit,
  selected,
  session,
  status,
  age,
}: {
  hit: SearchSessionHit;
  selected: boolean;
  session: Session | undefined;
  status: string | undefined;
  age: (value: string) => string;
}) {
  const state = sessionState(session ?? {}, status);
  const lit = state === "needs" || state === "work";
  // The owner's marks (the new look): unread and snoozed say so
  const mark = useRowMarks()(attentionKey(hit.id), { status });
  const meta = [
    hit.projectName,
    mark?.snooze === "snoozed" ? mark.long : null,
    `${STATE_WORD[state].toLowerCase()} ${age(hit.updatedAt)}`.trim(),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <Avatar {...agentAvatar(hit.agentType)} size="sm" />
      {mark?.unread && <UnreadDot />}
      <Highlight
        text={hit.name}
        ranges={hit.nameRanges}
        className={cn(
          "min-w-0 flex-1 truncate",
          mark?.unread && "font-semibold"
        )}
      />
      {mark?.spoken && <span className="sr-only">{mark.spoken}</span>}
      <span className="text-muted-foreground flex max-w-[45%] flex-none items-center gap-1.5 text-[13px]">
        {lit && <StateDot state={state} size={6} />}
        <span className="truncate">{meta}</span>
      </span>
      {selected && <Keycap>↵</Keycap>}
    </>
  );
}

function MessageRow({
  hit,
  age,
}: {
  hit: SearchMessageHit;
  age: (value: string) => string;
}) {
  const who = hit.role === "user" ? "You" : agentName(hit.agentType);
  return (
    <>
      <IconTile icon={MessageSquare} />
      <span className="flex min-w-0 flex-1 flex-col">
        <Highlight
          text={hit.snippet}
          ranges={hit.ranges}
          className="text-foreground/90 truncate"
        />
        <span className="text-muted-foreground truncate text-[13px]">
          {who} · {hit.sessionName}
        </span>
      </span>
      <span className="text-muted-foreground flex-none text-[13px]">
        {age(hit.ts)}
      </span>
    </>
  );
}

function FileRow({ hit }: { hit: SearchFileHit }) {
  return (
    <>
      <IconTile icon={FileText} />
      <Highlight
        text={hit.path}
        ranges={hit.pathRanges}
        className="nx:font-sans min-w-0 flex-1 truncate font-mono text-[13px]"
      />
      {hit.hits > 0 && (
        <span className="text-muted-foreground flex-none text-[13px] tabular-nums">
          {hit.hits} {hit.hits === 1 ? "hit" : "hits"}
        </span>
      )}
    </>
  );
}

const COMMAND_ICON: Record<SearchCommand["kind"], LucideIcon> = {
  script: Play,
  slash: SquareSlash,
  action: Undo2,
};

function CommandRow({ hit, query }: { hit: SearchCommand; query: string }) {
  const icon =
    hit.kind === "action" && hit.action === "diff"
      ? GitBranch
      : COMMAND_ICON[hit.kind];
  const delta =
    hit.kind === "action" &&
    hit.action === "diff" &&
    (hit.added !== undefined || hit.removed !== undefined);
  return (
    <>
      <IconTile icon={icon} accent={hit.kind === "action"} />
      <Highlight
        text={hit.label}
        ranges={termRanges(hit.label, query)}
        className="min-w-0 flex-1 truncate"
      />
      {delta && hit.kind === "action" ? (
        <span className="nx:font-sans flex flex-none items-center gap-1.5 font-mono text-xs tabular-nums">
          <span className="text-[var(--add)]">+{hit.added ?? 0}</span>
          <span className="text-[var(--del)]">−{hit.removed ?? 0}</span>
        </span>
      ) : (
        hit.detail && (
          <span
            className={cn(
              "text-muted-foreground max-w-[50%] flex-none truncate text-[13px]",
              hit.kind === "script" && "nx-code font-mono text-xs"
            )}
          >
            {hit.detail}
          </span>
        )
      )}
    </>
  );
}

/** A "Go to" row: the place's icon and name */
function PlaceRow({ placeId, label }: { placeId: PlaceId; label: string }) {
  const Icon = columnIcon(placeById(placeId).icon);
  return (
    <>
      {/* New look's desk rows share one icon treatment (IconTile's) */}
      <span className="bg-secondary text-muted-foreground nx-desk:h-6 nx-desk:w-6 nx-desk:bg-transparent nx-desk:text-[color:var(--nx-t2)] grid h-8 w-8 flex-none place-items-center rounded-lg">
        <Icon aria-hidden className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="text-muted-foreground flex-none text-xs">Go to</span>
    </>
  );
}

const ITEM_ICON: Record<string, LucideIcon> = {
  Asterisk,
  Bell,
  Columns2,
  Contrast,
  FlaskConical,
  Folder,
  Globe,
  Keyboard,
  Laptop,
  Maximize2,
  Minimize2,
  Monitor,
  Moon,
  PanelRight,
  Plus,
  Server,
  Settings,
  ShieldCheck,
  Smartphone,
  SquareSplitHorizontal,
  Sun,
  Terminal,
  Video,
  Zap,
};

/** New look's own row: a project, a Settings section or an action */
function ItemRow({ item, selected }: { item: PaletteItem; selected: boolean }) {
  return (
    <>
      <IconTile icon={ITEM_ICON[item.icon] ?? Settings} />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.detail && (
        <span className="text-muted-foreground flex-none text-xs">
          {item.detail}
        </span>
      )}
      {selected && <Keycap>↵</Keycap>}
    </>
  );
}

/** Find's appearance actions set the look the way Display does */
function AppearanceBridge({
  onReady,
}: {
  onReady: (fn: (mode: AppearanceMode) => void) => void;
}) {
  const { setLook } = useSyncedLook();
  useEffect(() => {
    onReady((mode) => setLook({ mode }));
  }, [onReady, setLook]);
  return null;
}

/**
 * New look only (mounted behind the flag, so with it off nothing here runs):
 * the projects, Settings sections and actions Find lists, from what the
 * page already has. The machines come from the cache, never a request
 */
function NextItems({
  projects,
  currentSessionId,
  onItems,
  onAppearance,
}: {
  projects: { id: string; name: string }[] | undefined;
  currentSessionId?: string;
  onItems: (items: PaletteItem[]) => void;
  onAppearance: (fn: (mode: AppearanceMode) => void) => void;
}) {
  const { theme } = useTheme();
  const layout = useLayoutMode();
  const { data: machines } = useQuery<MachinesResponse>({
    queryKey: machineKeys.list(),
    enabled: false,
  });
  const { labs } = useSnapshot(settingsPageStore);
  const split = useSnapshot(splitStore);
  const dock = useSnapshot(dockStore);
  const mac = useSnapshot(macHostStore);
  const { viewMode } = useSnapshot(mobileNavStore);
  const focus = useSnapshot(focusStore);
  // The focused session's marks (components/Attention/AttentionHost.tsx)
  const { attention: marks } = useSnapshot(sessionActionsStore);
  const items = useMemo(() => {
    const here = tabMachine();
    const touch =
      typeof window !== "undefined" &&
      window.matchMedia("(pointer: coarse)").matches;
    const mode: AppearanceMode =
      theme === "light" || theme === "dark" ? theme : "system";
    const enabled = !!machines?.enabled;
    return paletteItems({
      projects: projects ?? [],
      machines: enabled
        ? machines.machines
            .filter((m) => m.status === "approved" && m.id !== here)
            .map((m) => ({ id: m.id, name: m.name }))
        : [],
      onMachine: enabled && !!here,
      hubName: serverNameOr(machines?.serverName, "this server"),
      settings: settingsSections({
        machines: enabled,
        labs,
        keys: layout !== "desktop" || touch,
      }),
      mode,
      dock: dock.room
        ? isMacApp()
          ? inspectorShown(mac, viewMode)
          : dock.open
        : null,
      split: currentSessionId && splitOffered(layout) ? split.on : null,
      focus: focus.on,
      session: currentSessionId && marks ? { ...marks } : null,
    });
  }, [
    marks,
    theme,
    layout,
    machines,
    labs,
    split.on,
    dock.room,
    dock.open,
    mac,
    viewMode,
    focus.on,
    projects,
    currentSessionId,
  ]);
  useEffect(() => onItems(items), [items, onItems]);
  return <AppearanceBridge onReady={onAppearance} />;
}
