/**
 * Who a pull request belongs to on AgentOS: the chat behind it, whether it
 * is the owner's, whether their review is asked for, the local runs on its
 * commit, the counts and what stops it merging. Pure: the server passes in
 * what it read.
 */

import type { ParsedPull, ParsedView } from "./parse";
import {
  slugKey,
  type Blocker,
  type PullChat,
  type PullCounts,
  type PullItem,
} from "./types";

/** A hub chat, as matching needs it */
export interface ChatCandidate {
  sessionId: string;
  name: string;
  agent: string;
  /** The GitHub repository its branch is in (from its own remote) */
  slug: string | null;
  branch: string | null;
  prUrl: string | null;
  /** Not settled and not moved away */
  live: boolean;
  updatedAt: number;
  /** A linked machine's chat (lib/pulls/machines.ts); absent: the hub's */
  machine?: { id: string; name: string };
}

const sameLogin = (a: string | null, b: string | null) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** Whether a chat's branch is this pull request's (never a fork's) */
export function chatMatches(
  pull: Pick<ParsedPull, "repo" | "branch" | "url" | "cross">,
  c: ChatCandidate
): boolean {
  if (pull.cross) return false;
  if (pull.url && c.prUrl === pull.url) return true;
  return (
    !!c.slug &&
    slugKey(c.slug) === slugKey(pull.repo) &&
    c.branch === pull.branch
  );
}

/**
 * The chat behind a pull request: live over settled, then the newest. A
 * hub chat always wins; a linked machine's only when no hub chat matches
 */
export function matchChat(
  pull: Pick<ParsedPull, "repo" | "branch" | "url" | "cross">,
  candidates: readonly ChatCandidate[],
  hub: { id: string; name: string }
): PullChat | null {
  return (
    bestChat(
      pull,
      candidates.filter((c) => !c.machine),
      hub
    ) ??
    bestChat(
      pull,
      candidates.filter((c) => !!c.machine),
      hub
    )
  );
}

function bestChat(
  pull: Pick<ParsedPull, "repo" | "branch" | "url" | "cross">,
  candidates: readonly ChatCandidate[],
  hub: { id: string; name: string }
): PullChat | null {
  let best: ChatCandidate | null = null;
  for (const c of candidates) {
    if (!chatMatches(pull, c)) continue;
    if (
      !best ||
      (c.live && !best.live) ||
      (c.live === best.live && c.updatedAt > best.updatedAt)
    )
      best = c;
  }
  return best
    ? {
        sessionId: best.sessionId,
        name: best.name,
        agent: best.agent,
        machine: best.machine ?? hub,
      }
    : null;
}

/** Opened by the signed-in GitHub user, or from a branch a chat here made */
export function isMine(
  pull: Pick<ParsedPull, "author">,
  viewer: string | null,
  anyChat: boolean
): { mine: boolean; why: "author" | "chat" | null } {
  if (sameLogin(pull.author, viewer)) return { mine: true, why: "author" };
  if (anyChat) return { mine: true, why: "chat" };
  return { mine: false, why: null };
}

/** The signed-in user's own review is asked for (team requests don't count) */
export function reviewRequested(
  pull: Pick<ParsedPull, "requestedUsers">,
  viewer: string | null
): boolean {
  return pull.requestedUsers.some((u) => sameLogin(u, viewer));
}

/** A pull request with what AgentOS knows about it */
export function toItem(
  pull: ParsedPull,
  viewer: string | null,
  candidates: readonly ChatCandidate[],
  hub: { id: string; name: string }
): PullItem {
  const chat = matchChat(pull, candidates, hub);
  const anyChat =
    !!chat || (!pull.cross && candidates.some((c) => chatMatches(pull, c)));
  const { mine, why } = isMine(pull, viewer, anyChat);
  const { requestedUsers: _requested, ...rest } = pull;
  void _requested;
  return {
    ...rest,
    reviewRequested: reviewRequested(pull, viewer),
    mine,
    mineWhy: why,
    chat,
  };
}

/** A job or command run the hub sent, as matching needs it */
export interface RunRow {
  id: string;
  head: string | null;
  originSession: string | null;
  createdAt: number;
}

/**
 * Local runs for a pull request: up to 5 that ran this exact commit, newest
 * first; else the newest run its chat started ("latest run on this branch")
 */
export function localRunsFor(
  rows: readonly RunRow[],
  headSha: string,
  chatId: string | null
): { match: "commit" | "branch" | null; ids: string[] } {
  const sorted = [...rows].sort((a, b) => b.createdAt - a.createdAt);
  const head = headSha.toLowerCase();
  const byCommit = sorted
    .filter((r) => r.head?.toLowerCase() === head)
    .slice(0, 5);
  if (byCommit.length)
    return { match: "commit", ids: byCommit.map((r) => r.id) };
  if (chatId) {
    const latest = sorted.find((r) => r.originSession === chatId);
    if (latest) return { match: "branch", ids: [latest.id] };
  }
  return { match: null, ids: [] };
}

export function counts(
  items: readonly Pick<PullItem, "mine" | "reviewRequested" | "checks">[]
): PullCounts {
  const out: PullCounts = {
    all: items.length,
    mine: 0,
    review: 0,
    failing: 0,
    needYou: 0,
  };
  for (const p of items) {
    const failing = p.checks.failed > 0;
    if (p.mine) out.mine++;
    if (p.reviewRequested) out.review++;
    if (failing) out.failing++;
    if (p.reviewRequested || (p.mine && failing)) out.needYou++;
  }
  return out;
}

/** What GitHub says stops it merging, in order, and whether it merges cleanly */
export function blockers(
  view: Pick<ParsedView, "mergeable" | "mergeStateStatus"> & {
    pull: Pick<PullItem, "isDraft" | "review" | "checks">;
  },
  threadsOpen: number | null
): { blockers: Blocker[]; cleanMerge: boolean } {
  const out: Blocker[] = [];
  const { pull, mergeable, mergeStateStatus: status } = view;
  if (pull.isDraft) out.push({ kind: "draft" });
  if (mergeable === "CONFLICTING" || status === "DIRTY")
    out.push({ kind: "conflicts" });
  if (pull.checks.failed > 0)
    out.push({ kind: "checks_failing", n: pull.checks.failed });
  if (pull.checks.running > 0)
    out.push({ kind: "checks_running", n: pull.checks.running });
  if (pull.review === "changes_requested")
    out.push({ kind: "changes_requested" });
  if (pull.review === "review_required") out.push({ kind: "review_required" });
  if (threadsOpen !== null && threadsOpen > 0)
    out.push({ kind: "threads_open", n: threadsOpen });
  if (status === "BEHIND") out.push({ kind: "behind" });
  if (status === "BLOCKED" && !out.length) out.push({ kind: "blocked" });
  if ((mergeable === "UNKNOWN" || status === "UNKNOWN") && !out.length)
    out.push({ kind: "unknown" });
  return { blockers: out, cleanMerge: mergeable === "MERGEABLE" };
}
