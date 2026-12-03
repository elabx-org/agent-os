/**
 * Pull requests (Labs' "Pull requests"): the shapes the hub's read-only
 * GitHub reader returns to the owner's page, and the limits it keeps to.
 * Everything here that came from GitHub is someone else's text: the page
 * draws it as text only. Pure and client-safe.
 */

import type { RunState } from "../runs/types";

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
}

export interface PullRepo {
  slug: string;
  /** The first project's name */
  label: string;
  projects: { id: string; name: string }[];
  state: "ok" | GhProblem;
  count: number;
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
