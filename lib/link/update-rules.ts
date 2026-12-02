/**
 * Whether a linked machine may move to the version its hub runs
 * (scripts/agentos-machine.sh update). A version is a git commit of the
 * repository the machine was installed from; the hub only ever names the
 * commit, never where to fetch it. The machine moves forward only: to a
 * commit that comes after the one it runs in history (commit dates are
 * never trusted: whoever makes a commit sets them). Going back needs the
 * owner, on the machine itself: agent-os link update <commit> --allow-older
 *
 * What this guards against: a hub that is behind, rolled back, or runs a
 * stale branch. It is not a wall against someone who controls the hub: the
 * hub can open terminals on a machine that lets its sessions in, and from
 * one of those anyone can type that same command (or anything else).
 *
 * decideUpdate is pure; updateFacts asks git (no shell, no network) in the
 * running copy and in the fresh clone of the target.
 */

import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { home } from "./secrets";

/** A full commit id, as git prints it: 40 lowercase hex characters */
const COMMIT = /^[0-9a-f]{40}$/;

/** The commit, or null for anything else (short, prefixed, padded, options) */
export function parseCommit(value: unknown): string | null {
  return typeof value === "string" && COMMIT.test(value) ? value : null;
}

export interface UpdateFacts {
  /** The commit this copy runs */
  current: unknown;
  /** The commit the hub named */
  target: unknown;
  /** The target is a commit on a branch or tag of the pinned repository */
  targetKnown: boolean;
  /** current is an ancestor of target; null: current isn't in the clone */
  currentIsAncestor: boolean | null;
  /** target is an ancestor of current; null: unknown */
  targetIsAncestor: boolean | null;
  /** target is on the repository's main line (origin/HEAD); null: unknown */
  targetOnMain: boolean | null;
  /**
   * Where the running commit's line left the main line (in the running
   * copy) is an ancestor of target; null: unknown
   */
  forkIsAncestor: boolean | null;
  /** The owner asked for this on the machine itself */
  allowOlder: boolean;
}

export type UpdateRefusal =
  | "bad_commit"
  | "unknown_current"
  | "not_in_repo"
  | "older";

export type UpdateDecision =
  | {
      action: "update";
      why: "descendant" | "main_after_branch" | "owner_allowed";
    }
  | { action: "same" }
  | { action: "refuse"; code: UpdateRefusal };

export const UPDATE_REFUSALS: Record<UpdateRefusal, string> = {
  bad_commit: "that isn't a commit id",
  unknown_current: "can't tell which version runs here",
  not_in_repo: "that commit isn't on a branch of the AgentOS repository",
  older:
    "the server's version is older than this machine's, or is missing changes this machine has; to go back anyway, run on this machine: agent-os link update <commit> --allow-older",
};

export function decideUpdate(facts: UpdateFacts): UpdateDecision {
  const target = parseCommit(facts.target);
  if (!target) return { action: "refuse", code: "bad_commit" };
  const current = parseCommit(facts.current);
  if (!current) return { action: "refuse", code: "unknown_current" };
  if (target === current) return { action: "same" };
  if (!facts.targetKnown) return { action: "refuse", code: "not_in_repo" };
  if (facts.currentIsAncestor === true) {
    return { action: "update", why: "descendant" };
  }
  // A branch this machine followed (since merged or dropped): the main
  // line from where that branch left it, or later, is forward. Anything
  // else that isn't after this commit is going back, whatever its date.
  if (
    facts.targetIsAncestor !== true &&
    facts.targetOnMain === true &&
    facts.forkIsAncestor === true
  ) {
    return { action: "update", why: "main_after_branch" };
  }
  if (facts.allowOlder) return { action: "update", why: "owner_allowed" };
  return { action: "refuse", code: "older" };
}

// --- Asking git ---

type Git = (cwd: string, args: string[]) => { code: number; out: string };

const runGit: Git = (cwd, args) => {
  try {
    const out = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 60_000,
    });
    return { code: 0, out: out.trim() };
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    return { code: typeof status === "number" ? status : -1, out: "" };
  }
};

const has = (git: Git, dir: string, sha: string) =>
  git(dir, ["cat-file", "-e", `${sha}^{commit}`]).code === 0;

/** 0: yes, 1: no, anything else: git couldn't say */
function isAncestor(
  git: Git,
  dir: string,
  a: string,
  b: string
): boolean | null {
  const { code } = git(dir, ["merge-base", "--is-ancestor", a, b]);
  return code === 0 ? true : code === 1 ? false : null;
}

/** The repository's main line, as the clone set it (origin/HEAD) */
const MAIN = "refs/remotes/origin/HEAD";

/** Where `sha`'s line left the main line, in `dir`; null when unknown */
function forkPoint(git: Git, dir: string, sha: string): string | null {
  const { code, out } = git(dir, ["merge-base", sha, MAIN]);
  return code === 0 ? parseCommit(out) : null;
}

/**
 * What git says about moving from the copy in `runningDir` to `target`,
 * checked out in `cloneDir` (a fresh clone of the pinned repository).
 * Nothing is asked with a value that isn't a full commit id.
 */
export function updateFacts(
  runningDir: string,
  cloneDir: string,
  targetValue: unknown,
  allowOlder: boolean,
  git: Git = runGit
): UpdateFacts {
  const target = parseCommit(targetValue);
  const head = git(runningDir, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const current = head.code === 0 ? parseCommit(head.out) : null;
  const facts: UpdateFacts = {
    current,
    target: targetValue,
    targetKnown: false,
    currentIsAncestor: null,
    targetIsAncestor: null,
    targetOnMain: null,
    forkIsAncestor: null,
    allowOlder,
  };
  if (!target || !current || target === current) return facts;
  // On a branch or tag of the clone: not just any object the server had
  facts.targetKnown =
    has(git, cloneDir, target) &&
    git(cloneDir, [
      "for-each-ref",
      "--count=1",
      "--contains",
      target,
      "refs/remotes/origin",
      "refs/tags",
    ]).out !== "";
  if (!facts.targetKnown) return facts;
  if (has(git, cloneDir, current)) {
    facts.currentIsAncestor = isAncestor(git, cloneDir, current, target);
    facts.targetIsAncestor = isAncestor(git, cloneDir, target, current);
  }
  if (facts.currentIsAncestor === true) return facts;
  facts.targetOnMain = isAncestor(git, cloneDir, target, MAIN);
  // Asked of the running copy: it has this commit's history even when its
  // branch is gone from the repository now
  const fork = forkPoint(git, runningDir, current);
  if (fork && fork !== target && has(git, cloneDir, fork)) {
    facts.forkIsAncestor = isAncestor(git, cloneDir, fork, target);
  }
  if (facts.targetIsAncestor === null && has(git, runningDir, target)) {
    facts.targetIsAncestor = isAncestor(git, runningDir, target, current);
  }
  return facts;
}

// --- What was refused, so the machine doesn't fetch it again ---

export interface RefusedUpdate {
  sha: string;
  code: UpdateRefusal;
  at: number;
}

/**
 * How long a commit that wasn't in the repository is left alone: it may be
 * pushed later. An older commit stays older, so that is kept until another
 * update goes through.
 */
export const RETRY_MISSING_MS = 60 * 60_000;

export const refusedUpdatePath = () => path.join(home(), "update-refused.json");

export function readRefusedUpdate(now = Date.now()): RefusedUpdate | null {
  try {
    const value = JSON.parse(
      fs.readFileSync(refusedUpdatePath(), "utf8")
    ) as RefusedUpdate;
    if (!parseCommit(value.sha) || !(value.code in UPDATE_REFUSALS)) {
      return null;
    }
    if (value.code === "older") return value;
    return typeof value.at === "number" &&
      value.at <= now &&
      now - value.at < RETRY_MISSING_MS
      ? value
      : null;
  } catch {
    return null;
  }
}

/** The hub commit this machine stays ahead of (refused as older), if any */
export function heldBackFrom(): string | null {
  const refused = readRefusedUpdate();
  return refused?.code === "older" ? refused.sha : null;
}

export function writeRefusedUpdate(sha: string, code: UpdateRefusal): void {
  if (!parseCommit(sha)) return;
  try {
    fs.mkdirSync(home(), { recursive: true });
    fs.writeFileSync(
      refusedUpdatePath(),
      JSON.stringify({ sha, code, at: Date.now() }) + "\n",
      { mode: 0o600 }
    );
  } catch {
    // Only saves fetching it again
  }
}

export function clearRefusedUpdate(): void {
  fs.rmSync(refusedUpdatePath(), { force: true });
}
