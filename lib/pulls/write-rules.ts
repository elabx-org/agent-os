/**
 * The rules for the two writes, before anything is sent: what the confirm
 * sheet refuses to offer, what a fresh read must still agree with, what
 * the repository allows, and how many writes may run. Pure: the server
 * passes in what it read and the time.
 */

import type { ParsedView, RepoSettings } from "./parse";
import { isBranchName } from "./slug";
import type { MergeWait } from "./stacks";
import type {
  ApproveBody,
  MergeBody,
  MergeMethod,
  WriteAction,
  WriteRefusal,
} from "./types";

const sameLogin = (a: string | null, b: string | null) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** GitHub says it conflicts with its base */
export const hasConflicts = (
  v: Pick<ParsedView, "mergeable" | "mergeStateStatus">
) => v.mergeable === "CONFLICTING" || v.mergeStateStatus === "DIRTY";

/**
 * What the fresh read before a write no longer agrees with, the first in
 * order; null when everything the sheet showed still holds
 */
export function freshMismatch(
  fresh: Pick<ParsedView, "state" | "mergeable" | "mergeStateStatus"> & {
    pull: Pick<
      ParsedView["pull"],
      "headSha" | "base" | "isDraft" | "cross" | "checks"
    >;
  },
  body: ApproveBody | MergeBody,
  action: WriteAction
): WriteRefusal | null {
  if (fresh.state !== "OPEN") return "not_open";
  if (fresh.pull.headSha !== body.head) return "head_moved";
  if (fresh.pull.base !== body.base) return "base_changed";
  if (fresh.pull.isDraft) return "draft";
  if (action === "merge") {
    const m = body as MergeBody;
    if (hasConflicts(fresh)) return "conflicts";
    if (fresh.pull.cross !== m.fork) return "fork_unsaid";
    if (fresh.pull.checks.failed > m.failing) return "new_failure";
  }
  return null;
}

export interface SheetFacts {
  action: WriteAction;
  open: boolean;
  isDraft: boolean;
  author: string;
  viewer: string | null;
  conflicts: boolean;
  base: string;
  /** Merge only: the repository read; null when it failed */
  settings: RepoSettings | null;
  /** AgentOS's own sign-in is set up (writes need it); absent means yes */
  signIn?: boolean;
  /** Approve only: AgentOS already approved this exact head commit */
  approvedHere?: boolean;
  /** Merge only: the open pull request it goes into (lib/pulls/stacks.ts) */
  waits?: MergeWait | null;
}

/** Why the sheet can't offer the write at all; null when it can */
export function sheetStop(f: SheetFacts): WriteRefusal | null {
  if (!f.open) return "not_open";
  if (f.signIn === false) return "sign_in_needed";
  if (f.isDraft) return "draft";
  if (f.action === "approve") {
    if (sameLogin(f.viewer, f.author)) return "own_pull";
    return f.approvedHere ? "already_approved" : null;
  }
  // A stack merges bottom first: never into an open pull request's branch
  if (f.waits) return "stacked";
  if (f.conflicts) return "conflicts";
  if (!isBranchName(f.base)) return "odd_base";
  if (!f.settings) return "repo_unread";
  if (f.settings.queue) return "merge_queue";
  if (!f.settings.methods.length) return "method_not_allowed";
  if (f.settings.permission === "read") return "no_permission";
  return null;
}

/**
 * Whether the repository allows this merge, and whether AgentOS asks GitHub
 * to delete the branch: only when ticked, never a fork's, and not when the
 * repository already deletes it by itself
 */
export function mergeAllowed(
  settings: RepoSettings,
  method: MergeMethod,
  deleteBranch: boolean,
  cross: boolean
): { refusal: WriteRefusal } | { deleteBranch: boolean } {
  if (!settings.methods.includes(method))
    return { refusal: "method_not_allowed" };
  if (settings.permission === "read") return { refusal: "no_permission" };
  if (settings.queue) return { refusal: "merge_queue" };
  return {
    deleteBranch: deleteBranch && !cross && !settings.deleteOnMerge,
  };
}

/** AgentOS already sent an approval of exactly this commit */
export const approvedFromHere = (
  records: readonly { action: string; sha: string }[],
  head: string
) => records.some((r) => r.action === "approve" && r.sha === head);

/** At most this many writes in WRITE_WINDOW_MS */
export const WRITES_MAX = 10;
export const WRITE_WINDOW_MS = 10 * 60_000;

/** busy while one runs; too_many past 10 in 10 minutes; else null */
export function writeGate(
  state: { writing: boolean; writeTimes: readonly number[] },
  now: number
): "busy" | "too_many" | null {
  if (state.writing) return "busy";
  const recent = state.writeTimes.filter((t) => now - t < WRITE_WINDOW_MS);
  return recent.length >= WRITES_MAX ? "too_many" : null;
}
