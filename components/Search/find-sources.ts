/**
 * Find's sources beyond the search route (Phase 1, "Find anything"): runs,
 * pull requests, to-dos, automations, pipelines and the chats on linked
 * machines. Each list comes from the hook its own page uses (the same
 * route, the same owner guard); this file only says which sources show,
 * matches them against what's typed, ranks and caps them, and counts the
 * machines. No React, so the unit tests can run it.
 */

import type { Session } from "@/lib/db";
import { dbTimeMs } from "@/lib/agent-state";
import { termRanges } from "@/lib/search/highlight";
import type { HitRanges } from "@/lib/search/types";
import type { RunView } from "@/lib/runs/types";
import type { PullItem } from "@/lib/pulls/types";
import type { Todo } from "@/lib/todos/types";
import { refNumber, todoRef } from "@/lib/todos/view";
import type { Automation } from "@/lib/automations/types";
import type { PipelineListItem } from "@/lib/pipelines/types";

/** Find's extra groups, in the order they show */
export const FIND_SOURCES = [
  "elsewhere",
  "runs",
  "pulls",
  "todos",
  "automations",
  "pipelines",
] as const;
export type FindSource = (typeof FIND_SOURCES)[number];

export const FIND_LABEL: Record<FindSource, string> = {
  elsewhere: "Chats on other machines",
  runs: "Runs",
  pulls: "Pull requests",
  todos: "To-dos",
  automations: "Automations",
  pipelines: "Pipelines",
};

/** Rows a group shows before "Show all" */
export const FIND_CAP = 5;
/** Rows a group shows once "Show all" is chosen */
export const FIND_ALL_CAP = 50;

/** The Labs switches the sources follow, as the page reads them */
export interface FindFlags {
  runs: boolean;
  pipelines: boolean;
  pullRequests: boolean;
  todos: boolean;
  automations: boolean;
  /** Linked machines are on and at least one other is approved */
  machines: boolean;
}

/**
 * The sources shown with these switches: each only with its own on.
 * Pipelines need Runs too (the server answers 404 without both), and a
 * tab on a linked machine has no hub projects to list them for
 */
export function findSourcesOn(
  flags: FindFlags,
  onHub: boolean
): Set<FindSource> {
  const on = new Set<FindSource>();
  if (flags.machines) on.add("elsewhere");
  if (flags.runs) on.add("runs");
  if (flags.pullRequests) on.add("pulls");
  if (flags.todos) on.add("todos");
  if (flags.automations) on.add("automations");
  if (flags.runs && flags.pipelines && onHub) on.add("pipelines");
  return on;
}

const fold = (s: string) => s.normalize("NFKD").toLowerCase();

const terms = (query: string) =>
  fold(query.trim())
    .split(/\s+/)
    .filter((t) => t.length > 0);

const startsAWord = (text: string, term: string) =>
  text.split(/[\s/_.:#()-]+/).some((w) => w.startsWith(term));

/**
 * How well `query` names a row: 0 a word of the first field starts with
 * the whole query, 1 the first field holds it, 2 every word of the query is
 * in one of the fields; null not at all
 */
export function textRank(
  query: string,
  fields: readonly (string | null | undefined)[]
): number | null {
  const q = fold(query.trim());
  if (!q) return null;
  const main = fold(fields[0] ?? "");
  if (main.startsWith(q) || startsAWord(main, q)) return 0;
  if (main.includes(q)) return 1;
  const all = fields.filter(Boolean).map((f) => fold(f as string));
  const words = terms(q);
  if (words.length && words.every((t) => all.some((f) => f.includes(t))))
    return 2;
  return null;
}

/** A row of one of Find's extra groups */
export type FindRow =
  | { kind: "run"; run: RunView }
  | { kind: "pull"; pull: PullItem; project: string | null }
  | { kind: "todo"; todo: Todo }
  | { kind: "automation"; automation: Automation }
  | {
      kind: "pipeline";
      projectId: string;
      projectName: string;
      pipeline: PipelineListItem;
    }
  | {
      kind: "elsewhere";
      session: Session;
      machine: { target: string; name: string };
      status: string | null;
      nameRanges: HitRanges;
    };

/** A row's machine, for "N results from M machines"; null: no one machine */
export function rowMachine(row: FindRow): string | null {
  switch (row.kind) {
    case "run":
      return row.run.machine.id;
    case "elsewhere":
      return row.machine.target;
    default:
      return null;
  }
}

/** A row's React key, unique across the groups */
export function findRowKey(row: FindRow): string {
  switch (row.kind) {
    case "run":
      return `run:${row.run.id}`;
    case "pull":
      return `pr:${row.pull.repo}#${row.pull.number}`;
    case "todo":
      return `todo:${row.todo.id}`;
    case "automation":
      return `auto:${row.automation.id}`;
    case "pipeline":
      return `pl:${row.projectId}:${row.pipeline.file}`;
    case "elsewhere":
      return `away:${row.machine.target}:${row.session.id}`;
  }
}

/** Ranked, best first; ties keep the order `rows` came in */
function ranked<T>(
  rows: readonly T[],
  rank: (row: T) => number | null,
  newer: (row: T) => number
): T[] {
  return rows
    .map((row, at) => ({ row, at, r: rank(row) }))
    .filter((x): x is { row: T; at: number; r: number } => x.r !== null)
    .sort((a, b) => a.r - b.r || newer(b.row) - newer(a.row) || a.at - b.at)
    .map((x) => x.row);
}

const STATE_WORDS: Record<RunView["state"], string> = {
  queued: "queued waiting",
  running: "running",
  waiting: "waiting needs you",
  passed: "passed done",
  failed: "failed",
  cancelled: "cancelled stopped",
};

/**
 * Runs by title, pipeline step name, where it stands, status or project:
 * newest first, as the Runs list orders them
 */
export function matchRuns(query: string, runs: readonly RunView[]): FindRow[] {
  return runs
    .filter(
      (r) =>
        textRank(query, [
          r.title,
          r.detail,
          r.where,
          STATE_WORDS[r.state],
          r.project?.name,
          r.machine.name,
          ...(r.pipeline?.steps.map((s) => s.name) ?? []),
        ]) !== null
    )
    .sort((a, b) => b.startedAt - a.startedAt)
    .map((run) => ({ kind: "run", run }));
}

/**
 * Pull requests by title, number ("#212" or "212"), branch, repository or
 * project. The number exactly comes first
 */
export function matchPulls(
  query: string,
  pulls: readonly PullItem[],
  projectOf: (repo: string) => string | null
): FindRow[] {
  const q = query.trim();
  const asNumber = /^#?(\d+)$/.exec(q);
  return ranked(
    pulls,
    (p) =>
      asNumber && Number(asNumber[1]) === p.number
        ? -1
        : textRank(q, [p.title, p.branch, p.repo, projectOf(p.repo)]),
    (p) => p.updatedAt
  ).map((pull) => ({ kind: "pull", pull, project: projectOf(pull.repo) }));
}

/**
 * To-dos by number ("#12" or "12"), title (then notes and project), open
 * ones before done ones. The number exactly comes first; "#12" is only that
 */
export function matchTodos(query: string, todos: readonly Todo[]): FindRow[] {
  const q = query.trim();
  const asNumber = refNumber(q);
  const onlyNumber = asNumber !== null && q.startsWith("#");
  return ranked(
    todos,
    (t) => {
      const done = t.state === "done" ? 10 : 0;
      if (asNumber !== null && t.number === asNumber) return -1 + done / 100;
      if (onlyNumber) return null;
      const r = textRank(q, [t.title, t.projectName, t.notes]);
      return r === null ? null : r + done;
    },
    (t) => t.updatedAt
  ).map((todo) => ({ kind: "todo", todo }));
}

/** Automations by name (then project) */
export function matchAutomations(
  query: string,
  automations: readonly Automation[]
): FindRow[] {
  return ranked(
    automations,
    (a) => textRank(query, [a.name, a.projectName]),
    (a) => a.updatedAt
  ).map((automation) => ({ kind: "automation", automation }));
}

/** Saved pipelines by name (or file), with their project */
export function matchPipelines(
  query: string,
  lists: readonly {
    project: { id: string; name: string };
    pipelines: readonly PipelineListItem[];
  }[]
): FindRow[] {
  const rows = lists.flatMap((l) =>
    l.pipelines.map((pipeline): FindRow & { kind: "pipeline" } => ({
      kind: "pipeline",
      projectId: l.project.id,
      projectName: l.project.name,
      pipeline,
    }))
  );
  return ranked(
    rows,
    (r) =>
      textRank(query, [
        r.pipeline.name ?? r.pipeline.file,
        r.pipeline.file,
        r.projectName,
      ]),
    (r) => r.pipeline.last?.at ?? 0
  );
}

/** A session's last activity in ms, 0 when unknown */
function activityMs(s: Session): number {
  const ms = dbTimeMs(s.updated_at || s.created_at || "");
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Chats on the other machines by name, newest first. Names only: their
 * messages are on their own machines and are not searched from here
 */
export function matchElsewhere(
  query: string,
  rows: readonly {
    session: Session;
    machine: { target: string; name: string };
    status: string | null;
  }[]
): FindRow[] {
  const q = query.trim();
  if (!q) return [];
  return rows
    .filter((r) => !r.session.conductor_session_id)
    .map((r) => ({ ...r, nameRanges: termRanges(r.session.name || "", q) }))
    .filter((r) => r.nameRanges.length > 0)
    .sort((a, b) => activityMs(b.session) - activityMs(a.session))
    .map((r) => ({ kind: "elsewhere", ...r }));
}

/** One group as shown: its rows, and how many more "Show all" would add */
export interface FindGroup {
  source: FindSource;
  label: string;
  rows: FindRow[];
  /** Matches past the cap ("Show all 12") */
  more: number;
  total: number;
}

/**
 * The groups for what's typed: only the sources that are on, each capped
 * (FIND_CAP, or FIND_ALL_CAP once expanded), empty groups left out
 */
export function findGroups(
  matches: Partial<Record<FindSource, readonly FindRow[]>>,
  on: ReadonlySet<FindSource>,
  expanded: ReadonlySet<FindSource> = new Set()
): FindGroup[] {
  const out: FindGroup[] = [];
  for (const source of FIND_SOURCES) {
    const all = on.has(source) ? (matches[source] ?? []) : [];
    if (!all.length) continue;
    const cap = expanded.has(source) ? FIND_ALL_CAP : FIND_CAP;
    const rows = all.slice(0, cap);
    out.push({
      source,
      label: FIND_LABEL[source],
      rows,
      more: all.length - rows.length,
      total: all.length,
    });
  }
  return out;
}

/**
 * "12 results from 2 machines": only when more than one machine gave a
 * result. `here` is the machine the rest of Find's results are on (the
 * tab's), counted when any of them showed
 */
export function machineCountLine(
  total: number,
  groups: readonly FindGroup[],
  here: string,
  localResults: number
): string | null {
  const machines = new Set<string>();
  if (localResults > 0) machines.add(here);
  for (const g of groups)
    for (const row of g.rows) {
      const m = rowMachine(row);
      machines.add(m ?? here);
    }
  if (machines.size < 2) return null;
  return `${total} ${total === 1 ? "result" : "results"} from ${machines.size} machines`;
}

/** The second line of a row: plain words, no ids */
export function findRowMeta(row: FindRow, now = Date.now()): string {
  switch (row.kind) {
    case "run":
      return [row.run.where, row.run.project?.name, row.run.machine.name]
        .filter(Boolean)
        .join(" · ");
    case "pull":
      return [
        `#${row.pull.number}`,
        row.project ?? row.pull.repo,
        row.pull.branch,
      ]
        .filter(Boolean)
        .join(" · ");
    case "todo":
      return [
        todoRef(row.todo),
        TODO_WORD[row.todo.state],
        row.todo.projectName,
      ]
        .filter(Boolean)
        .join(" · ");
    case "automation":
      return [row.automation.enabled ? "On" : "Off", row.automation.projectName]
        .filter(Boolean)
        .join(" · ");
    case "pipeline":
      return row.projectName;
    case "elsewhere":
      return [row.machine.name, ageWords(activityMs(row.session), now)]
        .filter(Boolean)
        .join(" · ");
  }
}

const TODO_WORD: Record<Todo["state"], string> = {
  todo: "To do",
  started: "Started",
  done: "Done",
};

function ageWords(ms: number, now: number): string | null {
  if (!ms) return null;
  const m = Math.max(0, Math.round((now - ms) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

/** A row's title */
export function findRowTitle(row: FindRow): string {
  switch (row.kind) {
    case "run":
      return row.run.title;
    case "pull":
      return row.pull.title;
    case "todo":
      return row.todo.title;
    case "automation":
      return row.automation.name;
    case "pipeline":
      return row.pipeline.name ?? row.pipeline.file;
    case "elsewhere":
      return row.session.name || "Unnamed chat";
  }
}
