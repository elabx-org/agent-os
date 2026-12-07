/**
 * The Pull requests page's pure parts: what each filter keeps, the groups
 * by repository, the machine menu, and the short words a row and a check
 * say. No React and no DOM, so tests import it as is.
 */

import type { ParsedDiff } from "@/lib/diff-parser";
import { AUTOFIX_CHIP, AUTOFIX_SPOKEN } from "@/lib/pulls/autofix-rules";
import { HUB_TARGET } from "@/lib/machine-marker";
import { checkDraft, threadsDraft } from "@/lib/pulls/draft";
import {
  findStacks,
  stackPlace,
  type PullStack,
  type StackMember,
} from "@/lib/pulls/stacks";
import { HIDDEN_TOKEN } from "@/lib/pulls/text";
import type {
  PullCheck,
  PullCheckResponse,
  PullCounts,
  PullItem,
  PullMachineNote,
  PullRepo,
  PullsResponse,
  PullThread,
  PullView,
} from "@/lib/pulls/types";
import {
  emptyLine,
  listWords,
  repoLine,
  sendBlockedLine,
  statusWord,
  tagWord,
  type PullFilter,
} from "@/lib/pulls/words";
import { durationText } from "@/lib/runs/format";

export type { PullFilter };

export const FILTERS: PullFilter[] = ["all", "mine", "review", "failing"];

/** A chat on a linked machine whose pull request URL is this one exactly */
export interface MachineChat {
  machineId: string;
  machineName: string;
  /** For opening it there (components/Machines/useOtherMachinesNow.ts) */
  machineKind: "mac" | "server";
  sessionId: string;
  name: string;
  agent: string;
}

/** A pull request as the list draws it */
export interface PullRow {
  item: PullItem;
  /** Only when no chat on this server matched */
  machineChat: MachineChat | null;
  /** Yours: the server's word, or a chat on a linked machine made it */
  mine: boolean;
}

/** Chats on linked machines by the pull request URL they name */
export function machineChatsByUrl(
  rows: {
    machineId: string;
    machineName: string;
    machineKind: "mac" | "server";
    session: {
      id: string;
      name: string;
      agent_type?: string | null;
      pr_url?: string | null;
    };
  }[]
): Map<string, MachineChat> {
  const out = new Map<string, MachineChat>();
  for (const r of rows) {
    const url = r.session.pr_url;
    if (typeof url !== "string" || !url || out.has(url)) continue;
    out.set(url, {
      machineId: r.machineId,
      machineName: r.machineName,
      machineKind: r.machineKind,
      sessionId: r.session.id,
      name: String(r.session.name ?? "").slice(0, 200),
      agent: r.session.agent_type || "claude",
    });
  }
  return out;
}

export function toRows(
  pulls: PullItem[],
  machineChats: Map<string, MachineChat>
): PullRow[] {
  return pulls.map((item) => {
    const machineChat =
      !item.chat && !item.cross && item.url
        ? (machineChats.get(item.url) ?? null)
        : null;
    return { item, machineChat, mine: item.mine || !!machineChat };
  });
}

/** The machine a row's chat is on; null when no chat is behind it */
export function rowMachine(row: PullRow): string | null {
  return row.item.chat?.machine.id ?? row.machineChat?.machineId ?? null;
}

/** Does the row pass the filter and the machine menu */
export function keeps(
  row: PullRow,
  filter: PullFilter,
  machine: string | null
): boolean {
  if (machine && rowMachine(row) !== machine) return false;
  switch (filter) {
    case "all":
      return true;
    case "mine":
      return row.mine;
    case "review":
      return row.item.reviewRequested;
    case "failing":
      return row.item.checks.failed > 0;
  }
}

/** The segments' numbers, counting a linked machine's chat as yours */
export function rowCounts(rows: PullRow[]): PullCounts {
  let mine = 0;
  let review = 0;
  let failing = 0;
  let needYou = 0;
  for (const r of rows) {
    if (r.mine) mine += 1;
    if (r.item.reviewRequested) review += 1;
    if (r.item.checks.failed > 0) failing += 1;
    if (r.item.reviewRequested || (r.mine && r.item.checks.failed > 0))
      needYou += 1;
  }
  return { all: rows.length, mine, review, failing, needYou };
}

/**
 * "Any machine" and the machines a chat behind a pull request is on; the
 * menu shows only when there are two or more to choose between
 */
export function machineChoices(
  rows: PullRow[],
  hub: { id: string; name: string }
): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  const add = (id: string, name: string) => {
    if (!out.some((m) => m.id === id)) out.push({ id, name });
  };
  for (const r of rows) {
    if (r.item.chat) add(hub.id, hub.name);
    else if (r.machineChat)
      add(r.machineChat.machineId, r.machineChat.machineName);
  }
  // The server first, then the machines in the order they turn up
  out.sort((a, b) => (a.id === hub.id ? -1 : b.id === hub.id ? 1 : 0));
  return out;
}

export const showMachineMenu = (choices: unknown[]) => choices.length >= 2;

export interface PullGroup {
  slug: string;
  label: string;
  /** The slug, when the project's name doesn't already say it */
  sub: string | null;
  /** Why it couldn't be read, or null */
  line: string | null;
  /** Its line asks for Refresh (GitHub didn't answer) */
  retry: boolean;
  rows: PullRow[];
  /** The rows to draw: alone, or a stack's together, bottom first */
  blocks: PullBlock[];
  /** Known only from a linked machine's project: "on <machine>" */
  machine?: string;
}

/** A stack's row with its place, bottom first */
export interface StackRow {
  row: PullRow;
  member: StackMember;
}

/** One row on its own, or a stack's rows the filter kept, together */
export type PullBlock =
  | { kind: "row"; row: PullRow }
  | { kind: "stack"; stack: PullStack; rows: StackRow[] };

/**
 * The kept rows in order, with each stack's kept rows drawn together where
 * its first one comes, bottom first. Stacks are found from every row (the
 * filter can hide some of a stack, never change its places)
 */
export function stackBlocks(all: PullRow[], kept: PullRow[]): PullBlock[] {
  const stacks = findStacks(all.map((r) => r.item));
  const out: PullBlock[] = [];
  const drawn = new Set<PullStack>();
  for (const row of kept) {
    const at = stackPlace(stacks, row.item.repo, row.item.number);
    if (!at) {
      out.push({ kind: "row", row });
      continue;
    }
    if (drawn.has(at.stack)) continue;
    drawn.add(at.stack);
    const rows: StackRow[] = [];
    for (const member of at.stack.members) {
      const r = kept.find(
        (k) =>
          k.item.number === member.number &&
          k.item.repo.toLowerCase() === at.stack.repo.toLowerCase()
      );
      if (r) rows.push({ row: r, member });
    }
    out.push({ kind: "stack", stack: at.stack, rows });
  }
  return out;
}

/** Rows by repository, in the server's order; a repository GitHub didn't answer for shows its line */
export function groupRows(
  rows: PullRow[],
  repos: PullRepo[],
  filter: PullFilter,
  machine: string | null
): PullGroup[] {
  const kept = rows.filter((r) => keeps(r, filter, machine));
  const out: PullGroup[] = [];
  for (const repo of repos) {
    const key = repo.slug.toLowerCase();
    const mine = kept.filter((r) => r.item.repo.toLowerCase() === key);
    const everyRow = rows.filter((r) => r.item.repo.toLowerCase() === key);
    const line = repoLine(repo.slug, repo.state);
    if (!mine.length && !line) continue;
    const name = repo.slug.split("/")[1] ?? repo.slug;
    out.push({
      slug: repo.slug,
      label: repo.label,
      sub:
        repo.label.toLowerCase() === name.toLowerCase() ||
        repo.label.toLowerCase() === key
          ? null
          : repo.slug,
      line,
      retry: repo.state === "timeout" || repo.state === "failed",
      rows: mine,
      blocks: stackBlocks(everyRow, mine),
      ...(repo.machine ? { machine: machinesLabel(repo) } : {}),
    });
  }
  return out;
}

/** What the list says when the filter leaves nothing */
export const nothingLine = (filter: PullFilter) => emptyLine(filter);

/** "now", "14m", "3h", "2d", "5w", "1y": how long since */
export function ageText(at: number, now: number): string {
  const ms = Math.max(0, now - at);
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 14) return `${d}d`;
  if (d < 365) return `${Math.floor(d / 7)}w`;
  return `${Math.floor(d / 365)}y`;
}

/** The same in words, for a screen reader */
export function ageWords(at: number, now: number): string {
  const ms = Math.max(0, now - at);
  const min = Math.floor(ms / 60_000);
  const n = (v: number, one: string) => `${v} ${one}${v === 1 ? "" : "s"}`;
  if (min < 1) return "just now";
  if (min < 60) return `${n(min, "minute")} ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${n(h, "hour")} ago`;
  const d = Math.floor(h / 24);
  if (d < 14) return `${n(d, "day")} ago`;
  if (d < 365) return `${n(Math.floor(d / 7), "week")} ago`;
  return `${n(Math.floor(d / 365), "year")} ago`;
}

/** "Updated 2 minutes ago" beside Refresh */
export const updatedLine = (at: number, now: number) =>
  `Updated ${ageWords(at, now)}`;

/** A row's tag, counting a linked machine's chat as yours */
export const rowTag = (row: PullRow) =>
  tagWord({ mine: row.mine, reviewRequested: row.item.reviewRequested });

/**
 * The phone's one meta line: "#210 · approved · 3h", or the branch when
 * there's nothing else to say
 */
export function phoneMeta(row: PullRow, now: number): string {
  const word = statusWord(row.item);
  const tag = rowTag(row);
  const middle = word
    ? word.toLowerCase()
    : tag === "Needs your review"
      ? "needs your review"
      : row.item.branch;
  const fix = row.item.autofix ? ` · ${AUTOFIX_CHIP.toLowerCase()}` : "";
  return `#${row.item.number} · ${middle}${fix} · ${ageText(row.item.updatedAt, now)}`;
}

/** What the row's round mark shows */
export type PullMarkState = "failed" | "running" | "draft" | "passed" | "open";

export function pullMark(item: PullItem): PullMarkState {
  if (item.checks.failed > 0) return "failed";
  if (item.checks.running > 0) return "running";
  if (item.isDraft) return "draft";
  if (item.review === "approved" || item.checks.passed > 0) return "passed";
  return "open";
}

/** A row read out: title, number, tag, status, age */
export function rowLabel(row: PullRow, now: number): string {
  return [
    row.item.title,
    `number ${row.item.number}`,
    rowTag(row),
    statusWord(row.item),
    row.item.autofix ? AUTOFIX_SPOKEN : null,
    `updated ${ageWords(row.item.updatedAt, now)}`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** How long a check took; "" while it runs or when GitHub didn't say */
export function checkTook(check: PullCheck): string {
  if (check.state === "running") return "";
  if (check.startedAt === null || check.completedAt === null) return "";
  const ms = check.completedAt - check.startedAt;
  return ms >= 0 ? durationText(ms) : "";
}

/** The first seven of a commit */
export const sha7 = (sha: string) => sha.slice(0, 7);

/** Failed first, then running, then the rest, each by name */
export function sortChecks(checks: PullCheck[]): PullCheck[] {
  const rank = { failed: 0, running: 1, passed: 2, neutral: 3, skipped: 4 };
  return [...checks].sort(
    (a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name)
  );
}

/** A chat's state in a word or two */
export function chatStatusWords(status: string | undefined): string | null {
  switch (status) {
    case "running":
      return "working";
    case "waiting":
      return "waiting for you";
    case "idle":
      return "idle";
    default:
      return null;
  }
}

/** "Claude", "Codex": an agent's name as people say it */
export const agentName = (agent: string) =>
  agent ? agent.charAt(0).toUpperCase() + agent.slice(1) : "Claude";

/** The detail's tabs */
export type PullTab = "overview" | "changes" | "threads" | "checks";
export const TABS: PullTab[] = ["overview", "changes", "threads", "checks"];

export function tabLabel(tab: PullTab, openThreads: number | null): string {
  switch (tab) {
    case "overview":
      return "Overview";
    case "changes":
      return "Changes";
    case "threads":
      return openThreads && openThreads > 0
        ? `Threads ${openThreads}`
        : "Threads";
    case "checks":
      return "Checks";
  }
}

/** The open threads, the resolved ones after; "Hide resolved" leaves them out */
export function shownThreads(
  threads: PullThread[],
  hideResolved: boolean
): PullThread[] {
  const open = threads.filter((t) => !t.resolved);
  return hideResolved ? open : [...open, ...threads.filter((t) => t.resolved)];
}

/** "Hide resolved" starts on when any thread is open */
export const hideResolvedAtFirst = (threads: PullThread[]) =>
  threads.some((t) => !t.resolved);

/** "path, line 42", "path, lines 40 to 42" or the path alone */
export function threadPlace(t: PullThread): string {
  if (t.line === null) return t.path;
  if (t.startLine !== null && t.startLine !== t.line)
    return `${t.path}, lines ${t.startLine} to ${t.line}`;
  return `${t.path}, line ${t.line}`;
}

/** Where "Send to the chat" can go, or the line saying why it can't */
export type SendChoice =
  | { kind: "send"; sessionId: string; chatName: string }
  | { kind: "blocked"; line: string };

export function sendChoice({
  pull,
  machineChat,
  tabOnHub,
  hubName,
  sessionIds,
  what,
}: {
  pull: PullItem;
  machineChat: MachineChat | null;
  tabOnHub: boolean;
  hubName: string;
  /** The chats this page can open (this server's, while the tab is on it) */
  sessionIds: string[];
  what: "comments" | "failure";
}): SendChoice {
  const chat = pull.chat
    ? {
        onHub: pull.chat.machine.id === HUB_TARGET,
        machineName: pull.chat.machine.name,
      }
    : machineChat
      ? { onHub: false, machineName: machineChat.machineName }
      : null;
  const line = sendBlockedLine(chat, tabOnHub, hubName, what);
  if (line) return { kind: "blocked", line };
  // Matched by the server but no longer open here: nowhere to put it
  if (!pull.chat || !sessionIds.includes(pull.chat.sessionId))
    return {
      kind: "blocked",
      line: sendBlockedLine(null, tabOnHub, hubName, what)!,
    };
  return {
    kind: "send",
    sessionId: pull.chat.sessionId,
    chatName: pull.chat.name,
  };
}

/** The note a failing check puts in the chat's message box */
export function checkDraftFor(
  pull: PullItem,
  check: PullCheck | null,
  detail: Extract<PullCheckResponse, { state: "ok" }>
): string {
  return checkDraft({
    slug: pull.repo,
    number: pull.number,
    title: pull.title,
    branch: pull.branch,
    sha: pull.headSha,
    check: {
      name: detail.name,
      workflow: check?.workflow ?? null,
      conclusion: detail.checkState,
      title: detail.title,
      summary: detail.summary,
      tail: detail.tail,
    },
  });
}

/** The note the picked review threads put in the chat's message box */
export function threadsDraftFor(pull: PullItem, threads: PullThread[]): string {
  return threadsDraft({
    slug: pull.repo,
    number: pull.number,
    title: pull.title,
    branch: pull.branch,
    sha: pull.headSha,
    threads: threads.map((t) => ({
      path: t.path,
      line: t.line,
      outdated: t.outdated,
      comments: t.comments.map((c) => ({ author: c.author, body: c.body })),
    })),
  });
}

/** The view's checks with one name, the failing one first */
export function checkNamed(
  view: Pick<PullView, "checks">,
  name: string
): PullCheck | null {
  const all = view.checks.filter((c) => c.name === name);
  return all.find((c) => c.state === "failed") ?? all[0] ?? null;
}

/** A file longer than this shows its first lines, with Show all */
export const LONG_FILE_LINES = 400;
/** Files open at first while what they draw stays under this many lines */
export const OPEN_LINES = 2000;
/** And at most this many files open at first */
export const OPEN_FILES = 20;

/** A line longer than this (a minified file) draws its start at first */
export const LONG_LINE_CHARS = 2000;

/** Whether any line of a file's diff is too long to draw whole at first */
export const diffHasLongLine = (d: ParsedDiff): boolean =>
  d.hunks.some((h) => h.lines.some((l) => l.content.length > LONG_LINE_CHARS));

/** How many lines a file's diff draws */
export const diffLineCount = (d: ParsedDiff): number =>
  d.hunks.reduce((n, h) => n + h.lines.length + 1, 0);

/** Whether a file's name or lines carry a hidden character's code */
export const diffHasHidden = (d: ParsedDiff): boolean =>
  HIDDEN_TOKEN.test(d.oldFile) ||
  HIDDEN_TOKEN.test(d.newFile) ||
  d.hunks.some((h) => h.lines.some((l) => HIDDEN_TOKEN.test(l.content)));

/**
 * Which files start open: in order, up to 20 and while what they draw
 * stays under 2,000 lines (a long file counts its first 400). The first
 * file always opens
 */
export function diffPlan(files: ParsedDiff[]): {
  open: boolean;
  lines: number;
  long: boolean;
  wide: boolean;
  hidden: boolean;
}[] {
  let drawn = 0;
  return files.map((d, i) => {
    const lines = diffLineCount(d);
    const draws = Math.min(lines, LONG_FILE_LINES);
    const open = i === 0 || (i < OPEN_FILES && drawn + draws <= OPEN_LINES);
    if (open) drawn += draws;
    const wide = diffHasLongLine(d);
    return {
      open,
      lines,
      long: lines > LONG_FILE_LINES || wide,
      wide,
      hidden: diffHasHidden(d),
    };
  });
}

/**
 * A file's diff cut to its first `max` lines, whole hunks first, and each
 * line to its first 2,000 characters
 */
export function firstLines(d: ParsedDiff, max: number): ParsedDiff {
  const hunks: ParsedDiff["hunks"] = [];
  let left = max;
  for (const h of d.hunks) {
    if (left <= 1) break;
    const lines = h.lines
      .slice(0, left - 1)
      .map((l) =>
        l.content.length > LONG_LINE_CHARS
          ? { ...l, content: `${l.content.slice(0, LONG_LINE_CHARS)}…` }
          : l
      );
    hunks.push({ ...h, lines });
    left -= lines.length + 1;
  }
  return { ...d, hunks };
}

/** No repository could be read: the list has nothing to say about GitHub */
export const nothingRead = (data: Pick<PullsResponse, "repos">): boolean =>
  data.repos.length > 0 && data.repos.every((r) => r.state !== "ok");

/** Text cut near `limit` at a word, with one "…" and no stop before it */
export function cutText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let cut = text.slice(0, limit);
  const space = cut.search(/\s\S*$/);
  if (space > limit - 40) cut = cut.slice(0, space);
  return `${cut.replace(/[\s.,;:!?…]+$/u, "")}…`;
}

/** A description, with one "…" when the server cut it */
export const bodyText = (body: string, cut: boolean): string => {
  const t = body.replace(/\n{3,}/g, "\n\n");
  return cut && !t.endsWith("…") ? `${t.replace(/[\s.,;:!?]+$/u, "")}…` : t;
};

/** Linked machines whose own projects aren't in the list: older, offline or silent */
export function notListedMachines(machines: PullMachineNote[]): string[] {
  return machines.filter((m) => m.state !== "ok").map((m) => m.name);
}

/** The machines a repository is known from: "Build box and Mac Studio" */
export const machinesLabel = (repo: Pick<PullRepo, "machine" | "alsoOn">) =>
  repo.machine ? listWords([repo.machine.name, ...(repo.alsoOn ?? [])]) : "";

/** "on Mac Studio" beside a repository known only from that machine */
export const onMachineWords = (name: string) => `on ${name}`;
