/**
 * Pull requests (Labs' "Pull requests"): the shapes the hub's read-only
 * GitHub reader returns to the owner's page, and the limits it keeps to.
 * Everything here that came from GitHub is someone else's text: the page
 * draws it as text only. Pure and client-safe.
 */

import type { RunState } from "../runs/types";
import type { AutofixView } from "./autofix-rules";

/** Why a call to GitHub gave nothing */
export type GhProblem =
  | "gh_missing"
  | "signed_out"
  | "rate_limited"
  | "no_access"
  | "timeout"
  | "too_large"
  | "failed";

export type CheckState =
  | "failed"
  | "running"
  | "passed"
  | "skipped"
  | "neutral";

export interface PullChecks {
  total: number;
  failed: number;
  running: number;
  passed: number;
}

export interface PullCheck {
  name: string;
  workflow: string | null;
  /** A check run (GitHub Actions or an app) or a commit status */
  kind: "run" | "status";
  state: CheckState;
  startedAt: number | null;
  completedAt: number | null;
  description: string | null;
  url: string | null;
}

/** The chat on AgentOS whose branch the pull request is from */
export interface PullChat {
  sessionId: string;
  name: string;
  agent: string;
  machine: { id: string; name: string };
}

export interface PullItem {
  /** owner/name as GitHub spells it */
  repo: string;
  number: number;
  title: string;
  /** Only a https://github.com/<repo>/pull/<n> link, else null */
  url: string | null;
  author: string;
  isDraft: boolean;
  branch: string;
  base: string;
  /** The head commit, 40 lowercase hex */
  headSha: string;
  /** From a fork: never matched to a chat */
  cross: boolean;
  createdAt: number;
  updatedAt: number;
  review: "approved" | "changes_requested" | "review_required" | null;
  /** The signed-in GitHub user's review is requested (teams don't count) */
  reviewRequested: boolean;
  mine: boolean;
  mineWhy: "author" | "chat" | null;
  checks: PullChecks;
  chat: PullChat | null;
  /** Auto-fix failing checks is on for it (the list's chip) */
  autofix?: true;
}

export interface PullRepo {
  slug: string;
  /** The first project's name */
  label: string;
  projects: { id: string; name: string }[];
  state: "ok" | GhProblem;
  count: number;
  /** Set only when the repository is known only from a linked machine */
  machine?: { id: string; name: string };
  /** Other linked machines whose projects name it too */
  alsoOn?: string[];
}

export interface PullCounts {
  all: number;
  mine: number;
  review: number;
  failing: number;
  /** review ∪ (mine ∧ failing): the sidebar's number */
  needYou: number;
}

export interface PullsResponse {
  state: "ok" | "no_repos" | "gh_missing" | "signed_out" | "rate_limited";
  viewer: string | null;
  repos: PullRepo[];
  pulls: PullItem[];
  counts: PullCounts;
  fetchedAt: number;
  notes: { noGithub: number; reposLeftOut: number; pullsLeftOut: number };
  /** Approved linked machines and what they said; [] with "machines" off */
  machines?: PullMachineNote[];
}

/** From the last list only: asking for it never reaches GitHub */
export interface PullCountResponse {
  known: boolean;
  needYou: number;
  review: number;
  failing: number;
  at: number | null;
}

export type Blocker =
  | {
      kind:
        | "draft"
        | "conflicts"
        | "changes_requested"
        | "review_required"
        | "behind"
        | "blocked"
        | "unknown";
    }
  | { kind: "checks_failing" | "checks_running" | "threads_open"; n: number };

export interface LocalRun {
  /** "command:<id>" | "job:<id>", for openPage({kind: "runs", runId}) */
  id: string;
  title: string;
  machine: string;
  state: RunState;
  startedAt: number;
  durationMs: number | null;
  /** Unsaved files that went with the commit (0 when none) */
  unsaved: number;
  /** A pipeline run a trigger started: "pull request #12", "push to main abc1234" */
  trigger?: string;
}

export type PullLocal =
  | { state: "off" }
  | { state: "ok"; match: "commit" | "branch" | null; runs: LocalRun[] };

export interface PullView {
  state: "ok";
  pull: PullItem;
  body: string;
  bodyCut: boolean;
  additions: number;
  deletions: number;
  changedFiles: number;
  files: { path: string; additions: number; deletions: number }[];
  filesLeftOut: number;
  commits: { sha: string; headline: string; author: string; at: number }[];
  commitsLeftOut: number;
  checks: PullCheck[];
  blockers: Blocker[];
  cleanMerge: boolean;
  /** Null when GitHub didn't say */
  threads: { open: number; total: number } | null;
  local: PullLocal;
  /** GitHub's state of it, when it said */
  prState?: "open" | "closed" | "merged";
  /** What the owner did to it from AgentOS (memory only), newest first */
  fromAgentOS?: WriteRecord[];
  /** Auto-fix failing checks: its switch and where it is */
  autofix?: AutofixView;
}

export type PullViewResponse = PullView | { state: GhProblem };

export interface PullThread {
  id: string;
  path: string;
  line: number | null;
  startLine: number | null;
  side: "old" | "new";
  resolved: boolean;
  outdated: boolean;
  /** The last lines of the diff hunk it is on */
  hunk: string[];
  comments: { author: string; body: string; at: number }[];
  moreComments: number;
}

export type PullThreadsResponse =
  | { state: "ok"; threads: PullThread[]; total: number; open: number }
  | { state: GhProblem };

export type PullDiffResponse =
  | {
      state: "ok";
      text: string;
      cut: boolean;
      files: number;
      shownFiles: number;
      /** Hidden characters drawn as codes ("[U+202E]") in text */
      hidden: number;
    }
  | { state: GhProblem };

export type PullLogState =
  | "ok"
  | "none"
  | "too_large"
  | "no_access"
  | "not_actions";

export type PullCheckResponse =
  | {
      state: "ok";
      name: string;
      checkState: CheckState;
      title: string | null;
      summary: string | null;
      tail: string[];
      log: PullLogState;
    }
  | { state: GhProblem };

// What a repository, a number and the rest may look like

/** owner/name; the name is also checked by isRepoSlug */
export const REPO_SLUG =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
export const REPO_SLUG_MAX = 140;
export const PR_NUMBER_MAX = 999_999_999;
export const SHA = /^[0-9a-f]{40}$/;
export const JOB_ID = /^[0-9]{1,20}$/;
export const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(\[bot\])?$/;

/** A slug a pull request route takes: owner/name, at most 140, no "." or ".." name, no ".git" */
export function isRepoSlug(value: unknown): value is string {
  if (typeof value !== "string" || value.length > REPO_SLUG_MAX) return false;
  if (!REPO_SLUG.test(value)) return false;
  const name = value.split("/")[1];
  return name !== "." && name !== ".." && !/\.git$/i.test(name);
}

export const slugKey = (slug: string) => slug.toLowerCase();

/** Longest text kept, in characters */
export const CAPS = {
  title: 300,
  branch: 255,
  path: 1000,
  checkName: 200,
  workflow: 200,
  body: 20_000,
  comment: 4000,
  commit: 300,
  summary: 4000,
  description: 500,
  logLine: 300,
  hunkLines: 6,
} as const;

/** Most items kept */
export const COUNTS = {
  perRepo: 50,
  repos: 40,
  total: 500,
  files: 300,
  commits: 100,
  checks: 100,
  threads: 100,
  commentsPerThread: 20,
  diffChars: 1_000_000,
  diffFiles: 200,
  diffLines: 20_000,
  logLines: 60,
} as const;

// Approve and merge (second slice)

export type WriteAction = "approve" | "merge";
export type MergeMethod = "squash" | "merge" | "rebase";
export const MERGE_METHODS: readonly MergeMethod[] = [
  "squash",
  "merge",
  "rebase",
];

/** Refused before anything was sent */
export type WriteRefusal =
  | "not_open"
  | "head_moved"
  | "base_changed"
  | "draft"
  | "conflicts"
  | "fork_unsaid"
  | "new_failure"
  | "own_pull"
  | "method_not_allowed"
  | "merge_queue"
  | "no_permission"
  | "repo_unread"
  | "odd_base"
  | "read_failed"
  | "unknown_repo"
  | "busy"
  | "too_many"
  /** No AgentOS sign-in on this server: a coding agent could pass for the owner */
  | "sign_in_needed"
  /** AgentOS already sent an approval of this exact commit */
  | "already_approved"
  /** Merge only: it goes into another open pull request's branch (a stack) */
  | "stacked";

/** GitHub's answer to a write that was sent */
export type WriteProblem =
  | "own_pull"
  | "head_moved"
  | "merge_queue"
  | "draft"
  | "not_open"
  | "rules"
  | "not_mergeable"
  | "no_permission"
  | "rate_limited"
  | "signed_out"
  | "gh_missing"
  | "timeout"
  | "failed";

export interface WriteRecord {
  action: WriteAction;
  at: number;
  /** The commit it was pinned to, 40 lowercase hex */
  sha: string;
  method: MergeMethod | null;
  deletedBranch: boolean;
}

/** What the repository allows, from one read before a merge */
export interface MergeFacts {
  methods: MergeMethod[];
  deleteOnMerge: boolean;
  /** A branch of this repository may be deleted here (not a fork's) */
  canDelete: boolean;
  /** The base branch has a merge queue */
  queue: boolean;
  permission: "write" | "read" | "unknown";
}

/** The confirm sheet: built only from a fresh read, never from the list */
export interface PullSheet {
  state: "ok";
  action: WriteAction;
  repo: string;
  number: number;
  /** Hidden characters drawn as codes ("[U+202E]") */
  title: string;
  url: string | null;
  branch: string;
  base: string;
  headSha: string;
  commits: number;
  /** 100 or more commits */
  commitsMore: boolean;
  changedFiles: number;
  additions: number;
  deletions: number;
  author: string;
  viewer: string | null;
  cross: boolean;
  isDraft: boolean;
  open: boolean;
  checks: PullChecks;
  /** Names of failed checks, at most 5 */
  failing: string[];
  threadsOpen: number | null;
  mergeable: "yes" | "conflicts" | "unknown";
  review: PullItem["review"];
  /** GitHub says a rule blocks it (mergeStateStatus BLOCKED) */
  rule: boolean;
  behind: boolean;
  /** Known only from a linked machine's project */
  source: { machine: string; project: string; alsoOn?: string[] } | null;
  /** Merge only; null for approve */
  merge: MergeFacts | null;
  /**
   * Merge only: the open pull request it goes into, and its stack's bottom,
   * from a fresh read of the open list. Absent from an older server
   */
  waits?: { below: number; bottom: number | null } | null;
  stop: { reason: WriteRefusal; line: string } | null;
  readAt: number;
}

export type PullSheetResponse = PullSheet | { state: GhProblem };

/** What the approve route takes: exactly these keys */
export interface ApproveBody {
  repo: string;
  number: number;
  /** The head commit the sheet showed */
  head: string;
  /** The base the sheet showed */
  base: string;
}

/** What the merge route takes: exactly these keys */
export interface MergeBody extends ApproveBody {
  method: MergeMethod;
  deleteBranch: boolean;
  /** The sheet said it is from a fork */
  fork: boolean;
  /** How many failing checks the sheet showed */
  failing: number;
}

export type PullWriteResult =
  | { state: "done"; action: WriteAction; line: string; record: WriteRecord }
  | {
      state: "refused";
      action: WriteAction;
      reason: WriteRefusal;
      line: string;
      sent: false;
    }
  | {
      state: "failed";
      action: WriteAction;
      reason: WriteProblem;
      line: string;
      sent: true;
    };

export interface PullMachineNote {
  id: string;
  name: string;
  /** asking: no answer yet, one is on its way */
  state: "ok" | "old" | "offline" | "no_answer" | "asking";
}

// Review threads: reply, resolve and reopen (third slice)

export type ThreadAction = "reply" | "resolve" | "unresolve";
export const THREAD_ACTIONS: readonly ThreadAction[] = [
  "reply",
  "resolve",
  "unresolve",
];

/** A review thread's GraphQL id, as GitHub gives it ("PRRT_…") */
export const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9_=+/-]{3,199}$/;

/** The longest reply, in characters */
export const REPLY_MAX = 4000;

/** The largest body the thread route takes, in bytes */
export const THREAD_BODY_MAX = 32 * 1024;

/** What the thread route takes: exactly these keys */
export interface ThreadBody {
  repo: string;
  number: number;
  /** The thread's id, from the threads read */
  thread: string;
  /** The file it is on, as the page showed it: must still be so */
  path: string;
  action: ThreadAction;
  /** The reply, exactly as it will be posted; null for resolve and reopen */
  text: string | null;
}

/** Refused before anything was sent */
export type ThreadRefusal =
  | "unknown_thread"
  | "path_changed"
  | "already_resolved"
  | "not_resolved"
  | "read_failed"
  | "busy"
  | "too_many"
  | "empty"
  | "too_long"
  | "hidden_chars";

export type PullThreadResult =
  | { state: "done"; action: ThreadAction; line: string }
  | {
      state: "refused";
      action: ThreadAction;
      reason: ThreadRefusal;
      line: string;
      sent: false;
    }
  | {
      state: "failed";
      action: ThreadAction;
      reason: WriteProblem;
      line: string;
      sent: true;
    };

// Run checks on a machine, and why local and GitHub checks differ

/** One saved, approved pipeline "Run checks" can start */
export interface RunChecksPipeline {
  project: { id: string; name: string };
  /** The file's slug */
  file: string;
  name: string;
  /** sha256 of the bytes approved and shown */
  hash: string;
  machine: { name: string; id: string | null };
  /** Why it can't start there now, in words; null when it can */
  why: string | null;
}

export type PullPipelinesResponse =
  | {
      state: "ok";
      headSha: string;
      /** From a fork: nothing is offered */
      fork: boolean;
      open: boolean;
      pipelines: RunChecksPipeline[];
      /** Saved pipelines that aren't approved (as they are now) */
      notApproved: number;
      /** The projects behind the repository on this server */
      projects: { id: string; name: string }[];
      /** The last pick, by project id */
      last: Record<string, string>;
    }
  /** Runs or Pipelines is off in Labs */
  | { state: "off" }
  | { state: GhProblem };

/** What POST /api/pulls/run-checks takes: exactly these keys */
export interface RunChecksBody {
  repo: string;
  number: number;
  /** The head commit the page showed */
  head: string;
  project: string;
  file: string;
  /** The pipeline's bytes the page showed */
  hash: string;
}

export type RunChecksResult =
  | { state: "started"; runId: string; line: string }
  | { state: "refused"; line: string };

export type PullDifferResponse =
  | {
      state: "ok";
      /** Both sides ended on this commit and one passed, one failed */
      differ: boolean;
      lines: string[];
      local: { id: string; title: string; machine: string } | null;
    }
  | { state: GhProblem };
