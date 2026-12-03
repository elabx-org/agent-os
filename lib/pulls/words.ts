/**
 * Every plain line the Pull requests page says, in one place, so the
 * screens and the tests read the same words. Pure and client-safe.
 */

import type {
  Blocker,
  CheckState,
  GhProblem,
  PullCounts,
  PullItem,
  PullLogState,
  PullsResponse,
} from "./types";

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** The page's title */
export const PAGE_TITLE = "Pull requests";

export const LOADING_LINE = "Reading pull requests from GitHub…";
export const SERVER_ERROR_LINE =
  "AgentOS couldn't read pull requests. Press Refresh to try again.";

/** The line for a whole-page state; null when the list can show */
export function pageLine(state: PullsResponse["state"]): string | null {
  switch (state) {
    case "gh_missing":
      return "The GitHub program isn't installed on this server, so AgentOS can't read pull requests.";
    case "signed_out":
      return "GitHub isn't signed in on this server. In a terminal on this server, run gh auth login, then press Refresh.";
    case "rate_limited":
      return "GitHub says this account has made too many requests for now. Try again in a few minutes.";
    case "no_repos":
      return "None of your projects on this server has a GitHub repository.";
    case "ok":
      return null;
  }
}

/** The line under one repository's heading when it couldn't be read */
export function repoLine(slug: string, state: "ok" | GhProblem): string | null {
  switch (state) {
    case "ok":
      return null;
    case "no_access":
      return `This server's GitHub sign-in can't read ${slug}.`;
    case "too_large":
      return `${slug} has too many open pull requests to read here.`;
    case "signed_out":
      return pageLine("signed_out");
    case "rate_limited":
      return pageLine("rate_limited");
    case "gh_missing":
      return pageLine("gh_missing");
    case "timeout":
    case "failed":
      return `GitHub didn't answer for ${slug}. Press Refresh to try again.`;
  }
}

/**
 * The line for one pull request's part (its changes, threads or a check)
 * when it couldn't be read. `what` is "the changes", "the review threads",
 * "this check" or "this pull request"
 */
export function partLine(problem: GhProblem, what: string): string {
  switch (problem) {
    case "gh_missing":
      return `The GitHub program isn't installed on this server, so AgentOS can't read ${what}.`;
    case "signed_out":
      return pageLine("signed_out")!;
    case "rate_limited":
      return pageLine("rate_limited")!;
    case "no_access":
      return `This server's GitHub sign-in can't read ${what}.`;
    case "too_large":
      return `${capital(what)} is too large to read here.`;
    case "timeout":
    case "failed":
      return `GitHub didn't answer with ${what}. Try again.`;
  }
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export type PullFilter = "all" | "mine" | "review" | "failing";

/** The segment labels: long on desktop and the open Duo, short on a phone */
export function filterLabel(
  filter: PullFilter,
  counts: PullCounts,
  short: boolean
): string {
  const n = counts[filter];
  const names = short
    ? { all: "All", mine: "Mine", review: "Review", failing: "Failing" }
    : {
        all: "All",
        mine: "Mine",
        review: "Needs review",
        failing: "Failing",
      };
  // On a phone only Review carries its number, as in the mock
  if (short)
    return filter === "review" && n > 0
      ? `${names[filter]} ${n}`
      : names[filter];
  return n > 0 ? `${names[filter]} ${n}` : names[filter];
}

/** When a filter leaves nothing */
export function emptyLine(filter: PullFilter): string {
  switch (filter) {
    case "all":
      return "No open pull requests.";
    case "mine":
      return "None of the open pull requests are yours.";
    case "review":
      return "Nothing is waiting for your review.";
    case "failing":
      return "No pull request has a failing check.";
  }
}

export const ANY_MACHINE = "Any machine";

/** "2 need your review · 1 failing", "1 needs your review", or "Nothing needs you" */
export function headerLine(
  counts: Pick<PullCounts, "review" | "failing">
): string {
  const parts: string[] = [];
  if (counts.review > 0)
    parts.push(
      `${counts.review} ${counts.review === 1 ? "needs" : "need"} your review`
    );
  if (counts.failing > 0) parts.push(`${counts.failing} failing`);
  return parts.length ? parts.join(" · ") : "Nothing needs you";
}

/** The sidebar number's label for a screen reader */
export const countLabel = (n: number) =>
  `${n} pull ${n === 1 ? "request needs" : "requests need"} you`;

/** The foot of the list: one line each, only when it applies */
export function noteLines(
  notes: PullsResponse["notes"],
  machinesOnly: string[]
): string[] {
  const out: string[] = [];
  if (notes.noGithub > 0)
    out.push(
      notes.noGithub === 1
        ? "1 project has no GitHub repository, so it isn't listed."
        : `${notes.noGithub} projects have no GitHub repository, so they aren't listed.`
    );
  if (notes.reposLeftOut > 0)
    out.push("Only the first 40 repositories are read.");
  if (notes.pullsLeftOut > 0)
    out.push(`Only the first 500 pull requests are listed.`);
  if (machinesOnly.length)
    out.push(
      `Projects that are only on ${listWords(machinesOnly)} aren't listed. This server reads pull requests for its own projects.`
    );
  return out;
}

/** "a", "a and b", "a, b and c" */
export function listWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** A row's status word, the first that applies; null for none */
export function statusWord(
  item: Pick<PullItem, "checks" | "isDraft" | "review">
): string | null {
  if (item.checks.failed > 0)
    return plural(item.checks.failed, "check failing", "checks failing");
  if (item.checks.running > 0) return "Checks running";
  if (item.isDraft) return "Draft";
  if (item.review === "changes_requested") return "Changes requested";
  if (item.review === "approved") return "Approved";
  return null;
}

/** A row's tag: "Yours", "Needs your review" or none */
export function tagWord(
  item: Pick<PullItem, "mine" | "reviewRequested">
): string | null {
  if (item.mine) return "Yours";
  if (item.reviewRequested) return "Needs your review";
  return null;
}

/** The words after "Opened by {login}" */
export function stateWords(
  item: Pick<PullItem, "isDraft" | "review">
): string[] {
  const out: string[] = [];
  if (item.isDraft) out.push("Draft");
  if (item.review === "approved") out.push("Approved");
  if (item.review === "changes_requested") out.push("Changes requested");
  return out;
}

/** "Not ready to merge" reasons, in GitHub's terms made plain */
export function blockerText(b: Blocker, base: string): string {
  switch (b.kind) {
    case "draft":
      return "It is a draft";
    case "conflicts":
      return `It has conflicts with ${base}`;
    case "checks_failing":
      return `${plural(b.n, "GitHub check", "GitHub checks")} failing`;
    case "checks_running":
      return `${plural(b.n, "GitHub check", "GitHub checks")} still running`;
    case "changes_requested":
      return "Changes were requested";
    case "review_required":
      return "No approving review yet";
    case "threads_open":
      return `${plural(b.n, "thread", "threads")} not resolved`;
    case "behind":
      return `It is behind ${base}`;
    case "blocked":
      return `A rule on ${base} blocks merging`;
    case "unknown":
      return "GitHub hasn't worked out yet whether it can merge";
  }
}

export const NOT_READY = "Not ready to merge";
export const NOTHING_BLOCKING = "GitHub sees nothing blocking it";
export const cleanMergeLine = (base: string) => `No conflicts with ${base}`;

export function checkStateWord(state: CheckState): string {
  switch (state) {
    case "failed":
      return "Failed";
    case "running":
      return "Running";
    case "passed":
      return "Passed";
    case "skipped":
      return "Skipped";
    case "neutral":
      return "Neutral";
  }
}

/** "1 of 3 failed", "All 3 passed", "2 still running" */
export function checksLine(c: {
  total: number;
  failed: number;
  running: number;
  passed: number;
}): string {
  if (c.total === 0) return "No checks on this commit.";
  if (c.failed > 0) return `${c.failed} of ${c.total} failed`;
  if (c.running > 0) return `${c.running} still running`;
  if (c.passed === c.total) return `All ${c.total} passed`;
  return `${c.passed} of ${c.total} passed`;
}

/** Why there is no log to show; null when there is one */
export function logLine(log: PullLogState): string | null {
  switch (log) {
    case "ok":
      return null;
    case "none":
      return "GitHub keeps no log for this check.";
    case "too_large":
      return "This log is too large to read here.";
    case "not_actions":
      return "Only checks run by GitHub Actions have a log here.";
    case "no_access":
      return "This server's GitHub sign-in can't read this log.";
  }
}

/** The Local runs heading and its line */
export function localLine(
  match: "commit" | "branch" | null,
  sha7: string
): { heading: string; line: string | null } {
  if (match === "branch")
    return {
      heading: "Latest run on this branch",
      line: "No run on AgentOS used this exact commit.",
    };
  if (match === "commit")
    return { heading: `Local runs · ${sha7}`, line: null };
  return {
    heading: `Local runs · ${sha7}`,
    line: "No run on AgentOS used this commit.",
  };
}

/** "with 3 unsaved files" after a local run that carried unsaved changes */
export const unsavedWords = (n: number) =>
  n > 0 ? `with ${plural(n, "unsaved file", "unsaved files")}` : null;

export const NO_DESCRIPTION = "No description.";
export const NO_CHAT = "No chat on AgentOS has this branch.";
export const NO_THREADS = "No review threads.";
export const READING_CHANGES = "Reading the changes…";

export const filesLine = (n: number, add: number, del: number) =>
  `${plural(n, "file", "files")} changed +${add} −${del}`;
export const filesLeftLine = (k: number) =>
  `${plural(k, "more file isn't", "more files aren't")} listed.`;
export const commitsLeftLine = (k: number) =>
  `${plural(k, "earlier commit isn't", "earlier commits aren't")} listed.`;
export const diffCutLine = (shown: number, files: number) =>
  `This pull request is too large to show in full. ${shown} of ${files} files are shown.`;
export const threadsLine = (open: number, resolved: number) =>
  `${open} open · ${resolved} resolved`;
export const moreRepliesLine = (k: number) =>
  `${plural(k, "more reply", "more replies")} on GitHub`;

/** Why "Send to the chat" can't send, or null when it can */
export function sendBlockedLine(
  chat: { onHub: boolean; machineName: string } | null,
  tabOnHub: boolean,
  hubName: string,
  what: "comments" | "failure"
): string | null {
  if (!chat)
    return what === "comments"
      ? "No chat on AgentOS has this branch, so there is nowhere to send these."
      : "No chat on AgentOS has this branch, so there is nowhere to send this.";
  if (!chat.onHub)
    return `This chat is on ${chat.machineName}. Sending to it from here comes later.`;
  if (!tabOnHub) return `Switch to ${hubName} to send to its chats.`;
  return null;
}

export const sendCommentsLabel = (n: number) =>
  `Send ${plural(n, "comment", "comments")} to the chat`;
export const SEND_CHECK_LABEL = "Send to the chat";
export const SENT_COMMENTS_TOAST =
  "The comments are in the chat's message box. Read them, then press send.";
export const SENT_FAILURE_TOAST =
  "The failure is in the chat's message box. Read it, then press send.";
export const NOT_LANDED_TOAST =
  "The chat's message box didn't open, so nothing was put in it. Open the chat in its chat view, then try again.";

/** Under a list where no repository could be read */
export const NOTHING_READ_LINE = "No pull requests could be read.";
/** The worded button that asks GitHub again */
export const REFRESH_LABEL = "Refresh";
export const TRY_AGAIN_LABEL = "Try again";
/** While one pull request is read */
export const READING_PULL = "Reading the pull request…";
/** Threads: an open thread is there but none is ticked */
export const PICK_COMMENTS_LINE = "Pick the comments to send.";
/** Above a file of a diff that has direction marks or other hidden characters */
export const HIDDEN_CHARS_LINE =
  "This file has hidden characters that change how the code reads. Each one is shown as its code, such as [U+202E].";
/** Under a long file of a diff, of which only the first lines are drawn */
export const longFileLabel = (n: number) =>
  `Show all ${n.toLocaleString("en-GB")} lines`;
/** A file folded only because a line is very long (a minified file) */
export const LONG_LINES_LABEL = "Show the long lines in full";
