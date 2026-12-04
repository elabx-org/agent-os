/**
 * The new look's Projects (Labs' New look): which projects the desktop
 * sidebar lists under its places, what each row of the Projects list says
 * and which filters it offers, and what in one project waits on the owner.
 * Pure: type imports only, so the unit tests import it as is.
 */

import type { Project, Session } from "@/lib/db";

/** How many recently used projects the sidebar lists when none are pinned */
export const SIDEBAR_RECENT = 3;

/** SQLite's "YYYY-MM-DD HH:MM:SS" is UTC without saying so */
export function timeOf(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(
    /(Z|[+-]\d\d:?\d\d)$/.test(value) ? value : value.replace(" ", "T") + "Z"
  );
  return isNaN(ms) ? 0 : ms;
}

type SectionProject = Pick<
  Project,
  "id" | "name" | "is_uncategorized" | "sort_order" | "updated_at"
> & { pinned?: boolean };

type SectionSession = Pick<
  Session,
  "project_id" | "conductor_session_id" | "updated_at"
>;

export interface SidebarProjectSection<P> {
  title: "Pinned projects" | "Recent projects";
  pinned: boolean;
  projects: P[];
}

/**
 * The sidebar's project section: the owner's pinned projects in their own
 * order; with none pinned, the `limit` most recently used (by their
 * sessions, else when the project itself last changed). Null with no
 * projects at all. Uncategorized is never listed.
 */
export function sidebarProjectSection<P extends SectionProject>(
  projects: readonly P[],
  sessions: readonly SectionSession[],
  limit = SIDEBAR_RECENT
): SidebarProjectSection<P> | null {
  const own = projects.filter((p) => !p.is_uncategorized);
  const byOrder = (a: P, b: P) =>
    a.sort_order - b.sort_order ||
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  const pinned = own.filter((p) => p.pinned).sort(byOrder);
  if (pinned.length)
    return { title: "Pinned projects", pinned: true, projects: pinned };
  const used = new Map<string, number>();
  for (const s of sessions) {
    if (!s.project_id || s.conductor_session_id) continue;
    const at = timeOf(s.updated_at);
    if (at > (used.get(s.project_id) ?? 0)) used.set(s.project_id, at);
  }
  const lastUsed = (p: P) => used.get(p.id) ?? timeOf(p.updated_at);
  const recent = [...own]
    .sort((a, b) => lastUsed(b) - lastUsed(a) || byOrder(a, b))
    .slice(0, limit);
  if (!recent.length) return null;
  return { title: "Recent projects", pinned: false, projects: recent };
}

/** A project's sessions as its row counts them */
export interface SessionCounts {
  /** Running in tmux (workers count with their conductor) */
  open: number;
  working: number;
  needs: number;
}

export const NO_SESSIONS: SessionCounts = { open: 0, working: 0, needs: 0 };

/**
 * Open sessions per project: live ones (a tmux behind them), how many of
 * them work and how many wait on the owner. Sessions without a project
 * count under "uncategorized"
 */
export function sessionCounts(
  sessions: readonly Pick<
    Session,
    "id" | "project_id" | "conductor_session_id"
  >[],
  statuses: Record<string, { status?: string } | undefined>,
  waiting: ReadonlySet<string>
): Record<string, SessionCounts> {
  const out: Record<string, SessionCounts> = {};
  for (const s of sessions) {
    if (s.conductor_session_id) continue;
    const status = statuses[s.id]?.status;
    if (!status || status === "dead") continue;
    const key = s.project_id || "uncategorized";
    const c = (out[key] ??= { ...NO_SESSIONS });
    c.open++;
    if (waiting.has(s.id)) c.needs++;
    else if (status === "running") c.working++;
  }
  return out;
}

/** "3 sessions · 2 working", "1 session · 1 needs you", "1 session · Idle" */
export function sessionsLine(c: SessionCounts): string {
  if (!c.open) return "No sessions";
  const parts = [`${c.open} session${c.open === 1 ? "" : "s"}`];
  if (c.needs) parts.push(`${c.needs} ${c.needs === 1 ? "needs" : "need"} you`);
  if (c.working) parts.push(`${c.working} working`);
  if (!c.needs && !c.working) parts.push("Idle");
  return parts.join(" · ");
}

/** The machine a row's project lives on */
export interface RowMachine {
  /** The tab's own machine: null; else the target that opens it there */
  target: string | null;
  name: string;
}

export interface FilterableRow {
  machine: RowMachine;
  counts: SessionCounts;
}

/** "all", "sessions", or "on:<target>" for one linked machine */
export type ProjectFilter = "all" | "sessions" | `on:${string}`;

export interface ProjectFilterChoice {
  id: ProjectFilter;
  label: string;
}

/**
 * The list's filters: All, With sessions, then one per other machine that
 * has projects listed, in the order they first appear
 */
export function projectFilters(
  rows: readonly FilterableRow[]
): ProjectFilterChoice[] {
  const out: ProjectFilterChoice[] = [
    { id: "all", label: "All" },
    { id: "sessions", label: "With sessions" },
  ];
  const seen = new Set<string>();
  for (const r of rows) {
    const target = r.machine.target;
    if (target === null || seen.has(target)) continue;
    seen.add(target);
    out.push({ id: `on:${target}`, label: `On ${r.machine.name}` });
  }
  return out;
}

/** The rows a filter keeps; a filter no longer offered keeps them all */
export function filterProjectRows<R extends FilterableRow>(
  rows: readonly R[],
  filter: ProjectFilter
): R[] {
  if (filter === "sessions") return rows.filter((r) => r.counts.open > 0);
  if (filter.startsWith("on:")) {
    const target = filter.slice(3);
    const kept = rows.filter((r) => r.machine.target === target);
    return kept.length ? kept : [...rows];
  }
  return [...rows];
}

/** The newest run per project id (runs without a project are left out) */
export function latestRunByProject<
  R extends { project: { id: string } | null; startedAt: number },
>(runs: readonly R[]): Map<string, R> {
  const out = new Map<string, R>();
  for (const run of runs) {
    if (!run.project) continue;
    const had = out.get(run.project.id);
    if (!had || run.startedAt > had.startedAt) out.set(run.project.id, run);
  }
  return out;
}

/** Open pull requests per project id, through the repositories that name it */
export function pullsByProject<P extends { repo: string }>(
  repos: readonly { slug: string; projects: { id: string }[] }[],
  pulls: readonly P[]
): Map<string, P[]> {
  const out = new Map<string, P[]>();
  for (const repo of repos) {
    const slug = repo.slug.toLowerCase();
    const mine = pulls.filter((p) => p.repo.toLowerCase() === slug);
    for (const { id } of repo.projects) {
      const had = out.get(id) ?? [];
      out.set(id, [...had, ...mine.filter((p) => !had.includes(p))]);
    }
  }
  return out;
}

/** How many instructions the text holds: its lines with words, not headings */
export function instructionCount(text: string | null | undefined): number {
  if (!text) return 0;
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#")).length;
}

/** A pipeline as the project's page needs it */
export interface PipelineLike {
  file: string;
  name: string | null;
  approval: "approved" | "changed" | "chat" | "new";
  /** Why the file can't be used */
  error: string | null;
}

/** Whether a pipeline's version waits for the owner's approval */
export const needsApproval = (p: PipelineLike) =>
  !p.error && p.approval !== "approved";

/** "Changed, needs your approval", "Needs your approval", "Approved" */
export function approvalLine(p: PipelineLike): string {
  if (p.error) return "Can't be used";
  if (p.approval === "approved") return "Approved";
  if (p.approval === "changed") return "Changed, needs your approval";
  return "Needs your approval";
}

/** One thing in a project that waits on the owner */
export type ProjectNeed =
  | { kind: "session"; id: string; title: string }
  | { kind: "pipeline"; file: string; name: string; line: string }
  | { kind: "pull"; repo: string; number: number; title: string }
  | { kind: "instructions"; count: number };

/**
 * What in one project waits on the owner, in this order: sessions asking
 * (permission or an answer), pipeline versions to approve, pull requests
 * whose review is asked of them, then suggested instructions
 */
export function projectNeeds(input: {
  waiting: readonly { id: string; title: string }[];
  pipelines: readonly PipelineLike[];
  pulls: readonly {
    repo: string;
    number: number;
    title: string;
    reviewRequested: boolean;
  }[];
  suggestions: number;
}): ProjectNeed[] {
  const out: ProjectNeed[] = input.waiting.map((s) => ({
    kind: "session",
    id: s.id,
    title: s.title,
  }));
  for (const p of input.pipelines)
    if (needsApproval(p))
      out.push({
        kind: "pipeline",
        file: p.file,
        name: p.name ?? p.file,
        line: approvalLine(p),
      });
  for (const p of input.pulls)
    if (p.reviewRequested)
      out.push({
        kind: "pull",
        repo: p.repo,
        number: p.number,
        title: p.title,
      });
  if (input.suggestions > 0)
    out.push({ kind: "instructions", count: input.suggestions });
  return out;
}

/** "1 suggestion to review", "3 suggestions to review" */
export const suggestionsLine = (n: number) =>
  `${n} suggestion${n === 1 ? "" : "s"} to review`;

/** The first `limit` files a run kept (none for a run that keeps nothing) */
export function keptFileNames(
  kept: { items: readonly object[] } | null | undefined,
  limit = 3
): string[] {
  if (!kept) return [];
  const names: string[] = [];
  for (const item of kept.items) {
    // A file kept has its name; one that wasn't has only its path and why
    const name = (item as { name?: unknown }).name;
    if (typeof name !== "string") continue;
    names.push(name);
    if (names.length >= limit) break;
  }
  return names;
}
