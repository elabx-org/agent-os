/**
 * The places: the pages a person goes to rather than a session (Now, Runs,
 * All sessions, Running, Mocks, Runners). One list for every way in: the
 * desktop sidebars, More on the phone and the Duo (and the iOS app's More),
 * the Duo column's slots and Find's "Go to". A later place is added here
 * once.
 *
 * Pure: only type imports, so tests import it without a DOM.
 */

import type { ColumnSlot } from "@/lib/column-spec";
import type { NavAction } from "@/lib/nav-actions";
import type { Surface } from "@/stores/surface";
import type { WorkspacePageKind } from "@/stores/workspacePage";

export type PlaceId =
  | "now"
  | "runs"
  | "all"
  | "running"
  | "mocks"
  | "runners"
  | "pullRequests"
  | "todos"
  | "automations"
  | "library";

/** What decides whether a place shows */
export interface PlaceFlags {
  /** Labs' Runs */
  runs: boolean;
  /** Labs' Running */
  running: boolean;
  /** A machine is linked and the tab is on the server */
  runners: boolean;
  /** Labs' Pull requests */
  pullRequests?: boolean;
  /** Labs' To-dos */
  todos?: boolean;
  /** Labs' Automations and goals */
  automations?: boolean;
  /** Labs' Coordinator chats, in the new look */
  library?: boolean;
}

export interface Place {
  id: PlaceId;
  /** Sentence case */
  label: string;
  /** lucide-react icon name, a key of components/ControlColumn/icons.ts */
  icon: string;
  /** SF Symbol, for the iOS app */
  symbol: string;
  /** What runNav does for it */
  nav: NavAction;
  /** The workspace page it opens on the desktop */
  page?: WorkspacePageKind;
  /** Shown only while this is true */
  needs?: keyof PlaceFlags;
  sidebar: boolean;
  more: boolean;
  palette: boolean;
  /** Offered as a column slot (Settings, Control column) */
  slot?: ColumnSlot;
  /** What Find's "Go to" also matches */
  keywords: string[];
}

export const PLACES: readonly Place[] = [
  {
    id: "now",
    label: "Now",
    icon: "Activity",
    symbol: "waveform.path.ecg",
    nav: "now",
    page: "now",
    sidebar: true,
    more: false,
    palette: true,
    keywords: ["home", "needs you", "working"],
  },
  // Labs' To-dos: after Now, as the plan draws it
  {
    id: "todos",
    label: "To-dos",
    icon: "ListTodo",
    symbol: "checklist",
    nav: "todos",
    page: "todos",
    needs: "todos",
    sidebar: true,
    more: true,
    palette: true,
    keywords: ["todo", "to do", "tasks", "board", "backlog"],
  },
  {
    id: "runs",
    label: "Runs",
    icon: "CirclePlay",
    symbol: "play.circle",
    nav: "runs",
    page: "runs",
    needs: "runs",
    sidebar: true,
    more: true,
    palette: true,
    slot: "runs",
    keywords: ["jobs", "scripts", "workflows", "agents"],
  },
  {
    id: "all",
    label: "All sessions",
    icon: "LayoutGrid",
    symbol: "square.grid.2x2",
    nav: "all",
    page: "all",
    sidebar: true,
    more: true,
    palette: true,
    keywords: ["sessions", "chats"],
  },
  {
    id: "running",
    label: "Running",
    icon: "MonitorPlay",
    symbol: "play.rectangle",
    nav: "running",
    page: "running",
    needs: "running",
    sidebar: true,
    more: true,
    palette: true,
    keywords: ["servers", "ports", "preview"],
  },
  {
    id: "mocks",
    label: "Mocks",
    icon: "GalleryVerticalEnd",
    symbol: "rectangle.on.rectangle",
    nav: "mocks",
    page: "mocks",
    sidebar: true,
    more: true,
    palette: true,
    keywords: ["designs"],
  },
  // Labs' Coordinator chats: what the plans' workers delivered, beside the
  // pages they published (Mocks)
  {
    id: "library",
    label: "Library",
    icon: "Library",
    symbol: "books.vertical",
    nav: "library",
    page: "library",
    needs: "library",
    sidebar: true,
    more: true,
    palette: true,
    keywords: ["delivered", "files", "coordinator", "plans", "outputs"],
  },
  {
    id: "runners",
    label: "Runners",
    icon: "Laptop",
    symbol: "cpu",
    nav: "runners",
    page: "runners",
    needs: "runners",
    sidebar: true,
    more: true,
    palette: true,
    keywords: ["machines", "jobs"],
  },
  {
    id: "pullRequests",
    label: "Pull requests",
    icon: "GitPullRequest",
    symbol: "arrow.triangle.pull",
    nav: "pulls",
    page: "pulls",
    needs: "pullRequests",
    sidebar: true,
    more: true,
    palette: true,
    keywords: ["pr", "pull requests", "reviews", "checks", "github"],
  },
  // Labs' Automations and goals: after Pull requests, as the plan draws it
  {
    id: "automations",
    label: "Automations",
    icon: "CalendarClock",
    symbol: "calendar.badge.clock",
    nav: "automations",
    page: "automations",
    needs: "automations",
    sidebar: true,
    more: true,
    palette: true,
    keywords: ["schedule", "scheduled", "cron", "recurring", "every day"],
  },
];

export function placeById(id: PlaceId): Place {
  return PLACES.find((p) => p.id === id)!;
}

/** The places shown in one spot, in PLACES order */
export function placesFor(
  flags: PlaceFlags,
  where: "sidebar" | "more" | "palette"
): Place[] {
  return PLACES.filter((p) => p[where] && (!p.needs || flags[p.needs]));
}

/** A place as the column and More draw it */
export interface PlaceItem {
  id: NavAction;
  symbol: string;
  icon: string;
  label: string;
}

export function placeItem(place: Place): PlaceItem {
  return {
    id: place.nav,
    symbol: place.symbol,
    icon: place.icon,
    label: place.label,
  };
}

/** Where More offers the places (from a session, its own mocks) */
export const MOCKS_FROM: Surface[] = [
  "session",
  "beside",
  "now",
  "projects",
  "project",
];

/**
 * The places More adds, in order: Runs (Labs), Running unless it's the page
 * showing, then All sessions, Mocks and Runners where MOCKS_FROM allows
 */
export function morePlaces(src: {
  surface: Surface;
  running: boolean;
  runners?: boolean;
  runs?: boolean;
  pullRequests?: boolean;
  todos?: boolean;
  automations?: boolean;
  library?: boolean;
}): PlaceItem[] {
  const from = MOCKS_FROM.includes(src.surface);
  const out: PlaceItem[] = [];
  if (src.runs && from && src.surface !== "runs")
    out.push(placeItem(placeById("runs")));
  if (src.running && src.surface !== "running")
    out.push(placeItem(placeById("running")));
  if (from) out.push(placeItem(placeById("all")));
  if (from) out.push(placeItem(placeById("mocks")));
  // Labs' Coordinator chats' Library, wherever its page isn't the one showing
  if (src.library && src.surface !== "library")
    out.push(placeItem(placeById("library")));
  if (src.runners && from) out.push(placeItem(placeById("runners")));
  // Labs' Pull requests, wherever its page isn't the one showing
  if (src.pullRequests && src.surface !== "pulls")
    out.push(placeItem(placeById("pullRequests")));
  // Labs' To-dos, wherever its page isn't the one showing
  if (src.todos && src.surface !== "todos")
    out.push(placeItem(placeById("todos")));
  // Labs' Automations and goals, wherever its page isn't the one showing
  if (src.automations && src.surface !== "automations")
    out.push(placeItem(placeById("automations")));
  return out;
}

/** The column slots the places add while their flags are on */
export function placeSlots(flags: Partial<PlaceFlags>): ColumnSlot[] {
  return PLACES.flatMap((p) =>
    p.slot && (!p.needs || flags[p.needs]) ? [p.slot] : []
  );
}

/** Find's "Go to": a label or keyword that starts with or holds the query */
export function matchPlaces(query: string, places: readonly Place[]): Place[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const score = (p: Place) => {
    const words = [p.label, ...p.keywords].map((w) => w.toLowerCase());
    if (words.some((w) => w.startsWith(q))) return 0;
    if (words.some((w) => w.includes(q))) return 1;
    return -1;
  };
  return places
    .map((p) => ({ p, s: score(p) }))
    .filter(({ s }) => s >= 0)
    .sort((a, b) => a.s - b.s)
    .map(({ p }) => p);
}
