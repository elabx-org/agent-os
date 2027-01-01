/**
 * Runs (Labs' Runs): the pure helpers the route and the page share. Reading
 * a query, filtering, counting, paging, and the words a run is shown with.
 * Client-safe: imports only types and the jobs' own pure words.
 */

import { tookText } from "../jobs/types";
import {
  RUN_SOURCES,
  type RunCounts,
  type RunFilterState,
  type RunQuery,
  type RunSource,
  type RunState,
  type RunView,
} from "./types";

export const RUN_LIMIT_DEFAULT = 50;
export const RUN_LIMIT_MAX = 200;
const FILTER_STATES: RunFilterState[] = ["all", "running", "failed", "waiting"];
const ID = /^[\w:.-]{1,200}$/;

/** What a run shows at most: its sources' text can be any length */
export const TITLE_MAX = 200;
export const DETAIL_MAX = 2000;

/** `text` cut to `max` characters, with an ellipsis when it was longer */
export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** A run that is still going: the page ticks its clock and asks again soon */
export const isLive = (state: RunState) =>
  state === "queued" || state === "running" || state === "waiting";

export const emptyQuery = (): RunQuery => ({
  state: "all",
  sources: null,
  project: null,
  machine: null,
  session: null,
  limit: RUN_LIMIT_DEFAULT,
  before: null,
});

/** "1732000000000~job:job_0123456789ab": a run's place in the list */
export function encodeCursor(run: Pick<RunView, "startedAt" | "id">): string {
  return `${Math.round(run.startedAt)}~${run.id}`;
}

export function decodeCursor(
  value: string | null | undefined
): { at: number; id: string } | null {
  const m = value ? /^(\d{1,16})~(.+)$/.exec(value) : null;
  if (!m || !ID.test(m[2])) return null;
  return { at: Number(m[1]), id: m[2] };
}

const word = (value: string | null): string | null => {
  const v = value?.trim();
  return v && ID.test(v) ? v : null;
};

/** The route's query string; anything unknown is left out, never refused */
export function parseRunQuery(params: URLSearchParams): RunQuery {
  const state = params.get("state") as RunFilterState | null;
  const limit = Math.floor(Number(params.get("limit")));
  const sources = (params.get("source") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is RunSource => RUN_SOURCES.includes(s as RunSource));
  return {
    state: state && FILTER_STATES.includes(state) ? state : "all",
    sources: sources.length ? [...new Set(sources)] : null,
    project: word(params.get("project")),
    machine: word(params.get("machine")),
    session: word(params.get("session")),
    limit:
      Number.isFinite(limit) && limit > 0
        ? Math.min(limit, RUN_LIMIT_MAX)
        : RUN_LIMIT_DEFAULT,
    before: decodeCursor(params.get("before")),
    ...(params.get("fresh") === "1" ? { fresh: true } : {}),
  };
}

/** The same query as a string for the route (the page's side) */
export function runQueryString(q: Partial<RunQuery>): string {
  const params = new URLSearchParams();
  if (q.state && q.state !== "all") params.set("state", q.state);
  if (q.sources?.length) params.set("source", q.sources.join(","));
  if (q.project) params.set("project", q.project);
  if (q.machine) params.set("machine", q.machine);
  if (q.session) params.set("session", q.session);
  if (q.limit) params.set("limit", String(q.limit));
  if (q.before)
    params.set(
      "before",
      encodeCursor({ startedAt: q.before.at, id: q.before.id })
    );
  if (q.fresh) params.set("fresh", "1");
  return params.toString();
}

/** Newest first; the same start falls back to the id, so paging is stable */
export function compareRuns(a: RunView, b: RunView): number {
  if (a.startedAt !== b.startedAt) return b.startedAt - a.startedAt;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export function matchesState(state: RunState, filter: RunFilterState): boolean {
  switch (filter) {
    case "all":
      return true;
    case "running":
      return state === "running" || state === "queued";
    case "failed":
      return state === "failed";
    case "waiting":
      return state === "waiting";
  }
}

/** Every filter but the state: what the segments count over */
export function scopeRuns(runs: readonly RunView[], q: RunQuery): RunView[] {
  return runs.filter(
    (r) =>
      (!q.sources || q.sources.includes(r.source)) &&
      (!q.project || r.project?.id === q.project) &&
      (!q.machine || r.machine.id === q.machine) &&
      (!q.session || r.startedBy?.sessionId === q.session)
  );
}

export function filterRuns(runs: readonly RunView[], q: RunQuery): RunView[] {
  return scopeRuns(runs, q).filter((r) => matchesState(r.state, q.state));
}

export function countRuns(runs: readonly RunView[]): RunCounts {
  const counts: RunCounts = { all: 0, running: 0, failed: 0, waiting: 0 };
  for (const r of runs) {
    counts.all += 1;
    if (matchesState(r.state, "running")) counts.running += 1;
    if (r.state === "failed") counts.failed += 1;
    if (r.state === "waiting") counts.waiting += 1;
  }
  return counts;
}

/** Sorted, after the cursor, at most q.limit; next is set when more follow */
export function pageRuns(
  runs: readonly RunView[],
  q: Pick<RunQuery, "limit" | "before">
): { runs: RunView[]; next: string | null } {
  const before = q.before;
  const sorted = [...runs]
    .sort(compareRuns)
    .filter(
      (r) =>
        !before ||
        r.startedAt < before.at ||
        (r.startedAt === before.at && r.id < before.id)
    );
  const page = sorted.slice(0, q.limit);
  return {
    runs: page,
    next:
      sorted.length > page.length && page.length
        ? encodeCursor(page[page.length - 1])
        : null,
  };
}

export function runStateWord(state: RunState): string {
  switch (state) {
    case "queued":
      return "Queued";
    case "running":
      return "Running";
    case "waiting":
      return "Waiting for you";
    case "passed":
      return "Passed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
  }
}

export const SOURCE_WORD: Record<RunSource, string> = {
  job: "Job",
  script: "Script",
  workflow: "Workflow",
  agent: "Background agent",
  command: "Command",
  pipeline: "Pipeline",
  plan: "Plan",
  automation: "Automation",
  research: "Research",
  compare: "Compare",
};

/** The kind beside a title in the list, short */
export const SOURCE_SHORT: Record<RunSource, string> = {
  ...SOURCE_WORD,
  agent: "Agent",
};

/** The source filter's words, plural */
export const SOURCE_PLURAL: Record<RunSource, string> = {
  job: "Jobs",
  script: "Scripts",
  workflow: "Workflows",
  agent: "Background agents",
  command: "Commands",
  pipeline: "Pipelines",
  plan: "Plans",
  automation: "Automations",
  research: "Research",
  compare: "Compare",
};

/** What started a run with a trigger: "Started by: schedule", "Tried by you" */
export function triggerText(trigger: NonNullable<RunView["trigger"]>): string {
  return trigger.kind === "you" ? trigger.text : `Started by: ${trigger.text}`;
}

/** "2m 14s", "45s", "1h 3m"; "Under a second" */
export function durationText(ms: number): string {
  return ms < 1000 ? "Under a second" : tookText(ms);
}

/** How long it took, or has taken so far; null when nobody knows */
export function runDuration(run: RunView, now: number): number | null {
  if (run.durationMs !== null) return run.durationMs;
  if (isLive(run.state)) return Math.max(0, now - run.startedAt);
  return null;
}

const DAY = 86_400_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const dayStart = (at: number) => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** "Just now", "5m ago", "3h ago", "Yesterday", "Mon", "12 Nov" (local time) */
export function whenText(at: number, now: number): string {
  const ago = now - at;
  if (ago < 60_000) return "Just now";
  if (ago < 3_600_000) return `${Math.floor(ago / 60_000)}m ago`;
  const days = Math.round((dayStart(now) - dayStart(at)) / DAY);
  if (days <= 0) return `${Math.floor(ago / 3_600_000)}h ago`;
  if (days === 1) return "Yesterday";
  const d = new Date(at);
  if (days < 7) return WEEKDAYS[d.getDay()];
  const year =
    d.getFullYear() === new Date(now).getFullYear()
      ? ""
      : ` ${d.getFullYear()}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${year}`;
}

/** "Tue 2 Dec, 14:02" (local time), for the detail */
export function fullWhenText(at: number, now: number): string {
  const d = new Date(at);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const year =
    d.getFullYear() === new Date(now).getFullYear()
      ? ""
      : ` ${d.getFullYear()}`;
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}${year}, ${time}`;
}

export interface RunGroup {
  /** The project's id; null for runs outside any project and for the groups on top */
  id: string | null;
  /** On the two groups on top: what their runs share is a state, not a project */
  live?: "waiting" | "running";
  name: string;
  runs: RunView[];
}

/**
 * By project, in the order each first shows: given newest first, a group
 * sits where its newest run would. Runs without a project are a group like
 * any other, so a new one is never pushed below older runs
 */
export function groupByProject(runs: readonly RunView[]): RunGroup[] {
  const groups = new Map<string | null, RunGroup>();
  for (const run of runs) {
    const id = run.project?.id ?? null;
    let group = groups.get(id);
    if (!group) {
      group = { id, name: run.project?.name ?? "No project", runs: [] };
      groups.set(id, group);
    }
    group.runs.push(run);
  }
  return [...groups.values()];
}

/**
 * The list's groups. Unfiltered, the runs still going come first whatever
 * their project (waiting for you, then running and queued), so one never
 * sits below a project's older runs; the finished ones follow by project.
 * Narrowed to a state, by project alone: the segment already says the state
 */
export function groupRuns(
  runs: readonly RunView[],
  liveFirst: boolean
): RunGroup[] {
  if (!liveFirst) return groupByProject(runs);
  const waiting = runs.filter((r) => r.state === "waiting");
  const going = runs.filter((r) => r.state !== "waiting" && isLive(r.state));
  const top: RunGroup[] = [];
  if (waiting.length)
    top.push({
      id: null,
      live: "waiting",
      name: "Waiting for you",
      runs: waiting,
    });
  if (going.length)
    top.push({ id: null, live: "running", name: "Running", runs: going });
  return [...top, ...groupByProject(runs.filter((r) => !isLive(r.state)))];
}

export interface ProjectDir {
  id: string;
  name: string;
  working_directory: string;
}

const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p);

/** The project whose folder holds `cwd`, the deepest one; "~" is `home` */
export function projectForCwd(
  cwd: string,
  projects: readonly ProjectDir[],
  home = ""
): { id: string; name: string } | null {
  const expand = (p: string) =>
    home && (p === "~" || p.startsWith("~/")) ? home + p.slice(1) : p;
  const at = trimSlash(expand(cwd.trim()));
  if (!at) return null;
  let best: ProjectDir | null = null;
  let bestLen = -1;
  for (const p of projects) {
    const dir = trimSlash(expand(p.working_directory?.trim() ?? ""));
    if (!dir || dir === "~") continue;
    const inside = at === dir || at.startsWith(dir === "/" ? "/" : `${dir}/`);
    if (inside && dir.length > bestLen) {
      best = p;
      bestLen = dir.length;
    }
  }
  return best ? { id: best.id, name: best.name } : null;
}

/** SQLite's datetime('now') text is UTC without a zone; epoch ms or null */
export function sqliteTime(
  value: string | number | null | undefined
): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (!value) return null;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value)
    ? `${value.replace(" ", "T")}Z`
    : value;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
}

/** "1 running · 1 failed · 1 waiting for you", or "Nothing running" */
export function countsLine(counts: RunCounts): string {
  const parts: string[] = [];
  if (counts.running) parts.push(`${counts.running} running`);
  if (counts.failed) parts.push(`${counts.failed} failed`);
  if (counts.waiting) parts.push(`${counts.waiting} waiting for you`);
  return parts.length ? parts.join(" · ") : "Nothing running";
}
