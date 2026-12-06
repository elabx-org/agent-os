/**
 * Labs' Coordinator chats: workers in their own git worktrees. A worker on
 * this server whose task runs beside others starts in a new worktree on
 * its own branch, coord/<plan short id>/<task slug>, made with AgentOS's
 * worktree mechanism (lib/worktrees.ts createWorktree, from the project's
 * HEAD) in its worktrees folder, so parallel workers never edit the same
 * checkout. Nothing is ever merged.
 *
 * When the plan is deleted each of its worktrees is removed only when it
 * is clean (nothing uncommitted, nothing untracked) and its branch holds
 * nothing new (no commits since it was made, or merged into the project's
 * HEAD), and its worker chat isn't running; otherwise it is kept and listed
 * for the owner, who alone removes it. Server only.
 */

import { execFile } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { promisify } from "util";
import { getRepoName, isGitRepo } from "@/lib/git";
import { createWorktree, getWorktreesDir } from "@/lib/worktrees";
import { branchFor, planShort, taskSlug, wantsWorktree } from "./rules";
import type { CoordStore, WorktreeRow } from "./store";
import type { Plan, PlanTask } from "./types";

const execFileAsync = promisify(execFile);

const expand = (p: string) => p.replace(/^~(?=$|\/)/, os.homedir());

/** argv git in a folder, with a timeout; its stdout */
async function git(cwd: string, args: string[], timeout = 15_000) {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    timeout,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

async function branchExists(repo: string, branch: string): Promise<boolean> {
  try {
    await git(repo, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The worktree a task's worker starts in, or null when it starts in the
 * project's own folder. Made (or, for a task tried again, the one it had
 * when it is still there) before its chat starts. Throws an Error whose
 * message says why not
 */
export async function worktreeFor(
  store: CoordStore,
  plan: Plan,
  task: PlanTask,
  projectPath: string
): Promise<{ path: string; branch: string; fresh: boolean } | null> {
  if (task.machine || task.isolate === false) return null;
  const repo = expand(projectPath);
  const isGit = await isGitRepo(repo);
  const want = wantsWorktree(task, plan, isGit);
  if (want === "no_git")
    throw new Error(
      "its own worktree needs the project to be a git repository"
    );
  if (!want) return null;
  // Tried again: the worktree it had, when it is still there
  const had = store.worktreeOfTask(task.id);
  if (had) {
    if (fs.existsSync(had.path))
      return { path: had.path, branch: had.branch, fresh: false };
    store.dropWorktree(had.id);
  }
  let branch = branchFor(plan.id, task);
  for (let n = 2; await branchExists(repo, branch); n++) {
    if (n > 9) throw new Error(`the branch ${branch} is taken`);
    branch = branchFor(plan.id, task, n);
  }
  const folder = path.join(
    getWorktreesDir(),
    `${getRepoName(repo)}-coord-${planShort(plan.id)}-${branch.split("/").pop() ?? taskSlug(task.title, task.position)}`
  );
  let made;
  try {
    // The commit it starts from: what "nothing new" is measured against
    const base = (
      await git(repo, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
    ).trim();
    made = await createWorktree({
      projectPath: repo,
      featureName: task.title,
      branchName: branch,
      worktreePath: folder,
      fromRef: base,
    });
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    throw new Error(`its worktree couldn't be made: ${said.slice(0, 120)}`);
  }
  store.addWorktree({
    planId: plan.id,
    sessionId: plan.sessionId,
    planTitle: plan.title,
    taskId: task.id,
    taskTitle: task.title,
    repoPath: repo,
    path: made.worktreePath,
    branch: made.branchName,
    baseCommit: made.baseBranch,
  });
  return { path: made.worktreePath, branch: made.branchName, fresh: true };
}

export interface WorktreeCheck {
  /** Nothing uncommitted or untracked in it */
  clean: boolean;
  /** Its branch holds no commit that isn't in the base or the project's HEAD */
  nothingNew: boolean;
  /** It is gone from the disk already */
  missing: boolean;
}

/** What a worktree holds, read with git; throws when git can't say */
export async function checkWorktree(w: WorktreeRow): Promise<WorktreeCheck> {
  if (!fs.existsSync(w.path))
    return { clean: true, nothingNew: true, missing: true };
  const status = await git(w.path, ["status", "--porcelain"]);
  const clean = status.trim() === "";
  let nothingNew = false;
  if (await branchExists(w.repoPath, w.branch)) {
    const ahead = Number(
      (
        await git(w.repoPath, [
          "rev-list",
          "--count",
          `${w.baseCommit}..refs/heads/${w.branch}`,
        ])
      ).trim()
    );
    if (ahead === 0) nothingNew = true;
    else {
      try {
        await git(w.repoPath, [
          "merge-base",
          "--is-ancestor",
          `refs/heads/${w.branch}`,
          "HEAD",
        ]);
        nothingNew = true;
      } catch {
        nothingNew = false;
      }
    }
  } else nothingNew = true;
  return { clean, nothingNew, missing: false };
}

/** Removes a worktree folder (forced only when the owner said so) */
async function removeFolder(w: WorktreeRow, force: boolean): Promise<void> {
  if (fs.existsSync(w.path)) {
    await git(
      w.repoPath,
      ["worktree", "remove", ...(force ? ["--force"] : []), "--", w.path],
      30_000
    );
  } else {
    await git(w.repoPath, ["worktree", "prune"]).catch(() => "");
  }
}

/** Deletes the branch: only ever one proven to hold nothing new */
async function dropBranch(w: WorktreeRow): Promise<void> {
  if (!w.branch.startsWith("coord/")) return;
  await git(w.repoPath, ["branch", "-D", "--", w.branch]).catch(() => "");
}

export interface ReleaseReport {
  removed: number;
  kept: number;
}

/**
 * A deleted plan's worktrees: each removed (folder and branch) when it is
 * clean, holds nothing new and its worker chat isn't running; otherwise
 * kept, with why, for the owner to remove
 */
export async function releasePlanWorktrees(
  store: CoordStore,
  planId: string,
  workerRunning: (taskId: string) => Promise<boolean>
): Promise<ReleaseReport> {
  const report: ReleaseReport = { removed: 0, kept: 0 };
  for (const w of store.worktreesOfPlan(planId)) {
    let why: string | null = null;
    try {
      if (await workerRunning(w.taskId))
        why = "Its worker chat is still running";
      else {
        const check = await checkWorktree(w);
        if (!check.clean) why = "It has changes that aren't committed";
        else if (!check.nothingNew)
          why = "Its branch has commits that aren't merged";
        else {
          await removeFolder(w, false);
          await dropBranch(w);
          store.dropWorktree(w.id);
          report.removed++;
          continue;
        }
      }
    } catch {
      why ??= "Git couldn't say whether it holds work";
    }
    store.keepWorktree(w.id, why);
    report.kept++;
  }
  return report;
}

/**
 * The owner's Remove of a kept worktree: its folder goes, uncommitted
 * changes with it; its branch stays unless it holds nothing new
 */
export async function removeKeptWorktree(
  store: CoordStore,
  w: WorktreeRow
): Promise<{ branchKept: boolean }> {
  let nothingNew = false;
  try {
    nothingNew = (await checkWorktree(w)).nothingNew;
  } catch {
    nothingNew = false;
  }
  await removeFolder(w, true);
  if (nothingNew) await dropBranch(w);
  store.dropWorktree(w.id);
  return { branchKept: !nothingNew };
}
