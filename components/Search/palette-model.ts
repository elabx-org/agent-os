/**
 * The ⌘K palette's pure parts (D-Search): which rows show under which
 * filter, in which order, the Tab filter cycle and the highlight split.
 * No React, so the unit tests can run it.
 */

import type { Session } from "@/lib/db";
import { dbTimeMs } from "@/lib/agent-state";
import { termRanges } from "@/lib/search/highlight";
import type {
  HitRanges,
  SearchResponse,
  SearchSessionHit,
} from "@/lib/search/types";
import { matchPlaces, type Place } from "@/lib/places";
import {
  matchItems,
  matchRank,
  quickItems,
  type PaletteItem,
} from "@/lib/palette-actions";
import { findRowKey, type FindGroup } from "./find-sources";
import type { SearchResult } from "./types";

/** The filters Tab cycles through ("tab Filter: All") */
export type PaletteFilter = "all" | "sessions" | "messages" | "files";

export const PALETTE_FILTERS: readonly PaletteFilter[] = [
  "all",
  "sessions",
  "messages",
  "files",
];

export const FILTER_LABEL: Record<PaletteFilter, string> = {
  all: "All",
  sessions: "Sessions",
  messages: "Messages",
  files: "Files",
};

/** Recent sessions shown before (or below the length of) a query */
export const RECENT_LIMIT = 8;

/**
 * The next filter on Tab (step 1) or Shift+Tab (step -1); Messages is
 * skipped while the index is off
 */
export function nextFilter(
  current: PaletteFilter,
  step: 1 | -1,
  messagesEnabled: boolean
): PaletteFilter {
  const filters = PALETTE_FILTERS.filter(
    (f) => messagesEnabled || f !== "messages"
  );
  const at = Math.max(0, filters.indexOf(current));
  return filters[(at + step + filters.length) % filters.length];
}

/** A session's last activity in ms (updated_at, else created_at); 0 unknown */
function activityMs(s: Session): number {
  const ms = dbTimeMs(s.updated_at || s.created_at || "");
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Whether `res` is the answer to what's typed now (not the previous
 * query's, kept on screen while the next one loads): Enter only acts then
 */
export function resultsCurrent(
  res: SearchResponse | undefined,
  typed: string,
  placeholder: boolean
): boolean {
  return !!res && !placeholder && res.query.trim() === typed.trim();
}

/**
 * The quick switcher part: the newest sessions (by updated_at), filtered by
 * name while a query is too short to search, as session hits
 */
export function recentSessionHits(
  sessions: readonly Session[],
  projectNames: Record<string, string>,
  query = "",
  limit = RECENT_LIMIT
): SearchSessionHit[] {
  const q = query.trim();
  return sessions
    .map((s) => ({ s, ranges: q ? termRanges(s.name || "", q) : [] }))
    .filter(({ ranges }) => !q || ranges.length > 0)
    .sort((a, b) => activityMs(b.s) - activityMs(a.s))
    .slice(0, limit)
    .map(({ s, ranges }) => ({
      id: s.id,
      name: s.name || "Unnamed session",
      agentType: s.agent_type || "claude",
      projectId: s.project_id,
      projectName: s.project_id ? (projectNames[s.project_id] ?? null) : null,
      branch: s.branch_name,
      updatedAt: s.updated_at,
      nameRanges: ranges,
    }));
}

/** The palette's sections, in display order */
export interface PaletteSections {
  /** "Go to": the places a query names (Labs' New look or Runs only) */
  places: SearchResult[];
  sessions: SearchResult[];
  messages: SearchResult[];
  /** Turn actions on the current session ("Actions · <session>") */
  actions: SearchResult[];
  files: SearchResult[];
  /** Scripts and slash commands */
  commands: SearchResult[];
  /** New look: the projects a query names */
  projects: SearchResult[];
  /** New look: actions (New session, side by side, appearance, machines) */
  apps: SearchResult[];
  /** Find's extra groups (find-sources.ts), each capped with "Show all" */
  elsewhere: SearchResult[];
  runs: SearchResult[];
  pulls: SearchResult[];
  todos: SearchResult[];
  automations: SearchResult[];
  pipelines: SearchResult[];
  /**
   * New look: an action the query names by its own words comes before Go to
   * rows found only by a keyword ("light": Use light appearance, then
   * Display)
   */
  appsFirst?: boolean;
}

export const EMPTY_SECTIONS: PaletteSections = {
  places: [],
  sessions: [],
  messages: [],
  actions: [],
  files: [],
  commands: [],
  projects: [],
  apps: [],
  elsewhere: [],
  runs: [],
  pulls: [],
  todos: [],
  automations: [],
  pipelines: [],
};

/** A response as sections, under a filter (commands and actions: All only) */
export function paletteSections(
  data: SearchResponse | undefined,
  filter: PaletteFilter
): PaletteSections {
  if (!data) return EMPTY_SECTIONS;
  const show = (kind: PaletteFilter) => filter === "all" || filter === kind;
  const commands = filter === "all" ? data.commands : [];
  return {
    ...EMPTY_SECTIONS,
    sessions: show("sessions")
      ? data.sessions.map((hit) => ({ kind: "session", hit }))
      : [],
    messages:
      show("messages") && data.messagesEnabled
        ? data.messages.map((hit) => ({ kind: "message", hit }))
        : [],
    actions: commands
      .filter((c) => c.kind === "action")
      .map((hit) => ({ kind: "command", hit })),
    files: show("files")
      ? data.files.map((hit) => ({ kind: "file", hit }))
      : [],
    commands: commands
      .filter((c) => c.kind !== "action")
      .map((hit) => ({ kind: "command", hit })),
  };
}

/**
 * Every row in display order: what ↑/↓ move over and ↵ opens. "Go to" comes
 * after the sessions, so ↵ on a query still opens the top session as before
 */
export function paletteRows(sections: PaletteSections): SearchResult[] {
  return sectionOrder(sections).flatMap((key) => sections[key]);
}

export type RowSection = Exclude<keyof PaletteSections, "appsFirst">;

/** The order the sections show in, the same for the rows and the list */
export function sectionOrder(sections: PaletteSections): RowSection[] {
  const tail: RowSection[] = [
    "runs",
    "pulls",
    "todos",
    "automations",
    "pipelines",
    "places",
    "messages",
    "actions",
    "files",
    "commands",
  ];
  return sections.appsFirst
    ? ["sessions", "elsewhere", "projects", "apps", ...tail]
    : ["sessions", "elsewhere", "projects", ...tail, "apps"];
}

/**
 * Find's extra groups into the sections (under All only): each group's
 * rows, then its "Show all N" row while more match than it shows
 */
export function withFindGroups(
  sections: PaletteSections,
  groups: readonly FindGroup[],
  filter: PaletteFilter
): PaletteSections {
  if (filter !== "all" || !groups.length) return sections;
  const next = { ...sections };
  for (const g of groups) {
    const rows: SearchResult[] = g.rows.map((row) => ({ kind: "find", row }));
    if (g.more > 0) rows.push({ kind: "more", source: g.source, more: g.more });
    next[g.source] = rows;
  }
  return next;
}

/** The rows that are results ("Show all" rows aren't counted) */
export function resultRowCount(rows: readonly SearchResult[]): number {
  return rows.filter((r) => r.kind !== "more").length;
}

/** A row's React key */
export function resultKey(result: SearchResult): string {
  switch (result.kind) {
    case "session":
      return `s:${result.hit.id}`;
    case "message":
      return `m:${result.hit.sessionId}:${result.hit.itemId}`;
    case "file":
      return `f:${result.hit.root}:${result.hit.path}`;
    case "command":
      return `c:${result.hit.id}`;
    case "place":
      return `place:${result.placeId}`;
    case "item":
      return `item:${result.item.id}`;
    case "find":
      return `x:${findRowKey(result.row)}`;
    case "more":
      return `more:${result.source}`;
  }
}

/**
 * New look's own rows for a query: the projects and Settings sections it
 * names, and the actions (with nothing typed, the few quick ones). All
 * empty while `on` is false, so Find is as before
 */
export function itemResults(
  query: string,
  items: readonly PaletteItem[],
  on: boolean
): {
  projects: SearchResult[];
  goto: SearchResult[];
  apps: SearchResult[];
  appsFirst: boolean;
} {
  const none = { projects: [], goto: [], apps: [], appsFirst: false };
  if (!on) return none;
  const row = (item: PaletteItem): SearchResult => ({ kind: "item", item });
  const of = (group: PaletteItem["group"]) =>
    items.filter((i) => i.group === group);
  const q = query.trim();
  if (!q) return { ...none, apps: quickItems(items).map(row) };
  const goto = matchItems(q, of("goto"), 4);
  const apps = matchItems(q, of("actions"), 5);
  const best = (list: PaletteItem[]) =>
    list.length ? (matchRank(q, list[0]) ?? 3) : 3;
  return {
    projects: matchItems(q, of("projects"), 5).map(row),
    goto: goto.map(row),
    apps: apps.map(row),
    appsFirst: best(apps) === 0 && best(goto) > 0,
  };
}

/**
 * "Go to" rows for a query: the places it names, only while Labs' New look
 * or Runs is on (off, Find is as before) and only for a query
 */
export function placeResults(
  query: string,
  places: readonly Place[],
  on: boolean
): SearchResult[] {
  if (!on || !query.trim()) return [];
  return matchPlaces(query, places).map((p) => ({
    kind: "place",
    placeId: p.id,
    label: p.label,
  }));
}

/** ↑/↓ within the rows, stopping at either end */
export function moveSelection(index: number, step: number, count: number) {
  if (count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, index + step));
}

/** One piece of highlighted text */
export interface HighlightPart {
  text: string;
  hit: boolean;
}

/**
 * `text` split at its ranges; ranges are clamped to the text, an overlap
 * keeps only its part past the previous range, empty ones are dropped
 */
export function highlightParts(
  text: string,
  ranges: HitRanges
): HighlightPart[] {
  const parts: HighlightPart[] = [];
  let at = 0;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  for (const [rawStart, rawEnd] of sorted) {
    const start = Math.max(at, Math.min(rawStart, text.length));
    const end = Math.min(rawEnd, text.length);
    if (end <= start) continue;
    if (start > at) parts.push({ text: text.slice(at, start), hit: false });
    parts.push({ text: text.slice(start, end), hit: true });
    at = end;
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return parts;
}
