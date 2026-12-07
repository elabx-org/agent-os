/**
 * Pipeline triggers' look at a project's remote, with no webhooks (this
 * server sits behind its sign-in): the branch heads from one
 * `git ls-remote` (which also says the default branch), the open pull
 * requests from one `gh pr list`, and a commit fetched into the project's
 * own repository under refs/agent-os/triggers/<id> so a run can take it
 * from there. Never asks anything for credentials. Server only.
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { isGhReady } from "../pr";
import { fakeGhOn } from "../pulls/gh";

const run = promisify(execFile);

const GIT_TIMEOUT_MS = 60_000;
const GH_TIMEOUT_MS = 20_000;

const GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "echo",
  SSH_ASKPASS: "echo",
  GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || "ssh -oBatchMode=yes",
};

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await run("git", args, {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    env: GIT_ENV,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

export interface Heads {
  /** branch -> commit */
  heads: Map<string, string>;
  defaultBranch: string | null;
}

/** "Couldn't read the remote: …" in plain words */
const plain = (error: unknown): string => {
  const text =
    error instanceof Error ? error.message : String(error ?? "it failed");
  if (
    /does not appear to be a git repository|No such remote|'origin'/.test(text)
  )
    return "This project has no remote called origin";
  if (/Authentication|Permission denied|could not read Username/i.test(text))
    return "The remote refused this server's sign-in";
  if (/not a git repository/i.test(text))
    return "This project's folder isn't a git repository";
  return "Couldn't reach the project's remote";
};

/** The remote's branch heads and its default branch */
export async function remoteHeads(dir: string): Promise<Heads | string> {
  try {
    const out = await git(
      ["ls-remote", "--symref", "origin", "HEAD", "refs/heads/*"],
      dir
    );
    const heads = new Map<string, string>();
    let defaultBranch: string | null = null;
    for (const line of out.split("\n")) {
      const sym = /^ref: refs\/heads\/(\S+)\tHEAD$/.exec(line);
      if (sym) {
        defaultBranch = sym[1];
        continue;
      }
      const m = /^([0-9a-f]{40})\trefs\/heads\/(\S+)$/.exec(line);
      if (m && heads.size < 2000) heads.set(m[2], m[1]);
    }
    return { heads, defaultBranch };
  } catch (error) {
    return plain(error);
  }
}

export interface OpenPull {
  number: number;
  base: string;
  head: string;
  sha: string;
  /** From a fork: never run */
  fork: boolean;
}

/** The repository's open pull requests (at most 100, newest first) */
export async function openPulls(dir: string): Promise<OpenPull[] | string> {
  if (!fakeGhOn() && !(await isGhReady().catch(() => false)))
    return "GitHub isn't signed in on this server";
  try {
    const { stdout } = await run(
      "gh",
      [
        "pr",
        "list",
        "--state",
        "open",
        "--json",
        "number,baseRefName,headRefName,headRefOid,isCrossRepository",
        "--limit",
        "100",
      ],
      { cwd: dir, timeout: GH_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }
    );
    const data = JSON.parse(stdout) as unknown;
    if (!Array.isArray(data)) return "GitHub's answer couldn't be read";
    const out: OpenPull[] = [];
    for (const p of data as Record<string, unknown>[]) {
      const sha = String(p?.headRefOid ?? "").toLowerCase();
      if (
        typeof p?.number !== "number" ||
        !/^[0-9a-f]{40}$/.test(sha) ||
        typeof p.baseRefName !== "string"
      )
        continue;
      out.push({
        number: p.number,
        base: p.baseRefName,
        head: typeof p.headRefName === "string" ? p.headRefName : "",
        sha,
        fork: p.isCrossRepository === true,
      });
    }
    return out;
  } catch {
    return "Couldn't read the pull requests from GitHub";
  }
}

/**
 * Fetches `ref` (refs/heads/<branch> or refs/pull/<n>/head) from origin
 * into refs/agent-os/triggers/<id> of the project's repository, and says
 * which commit it is now
 */
export async function fetchRef(
  dir: string,
  ref: string,
  triggerId: string
): Promise<string> {
  if (!/^refs\/(heads\/[A-Za-z0-9._/-]{1,200}|pull\/\d{1,9}\/head)$/.test(ref))
    throw new Error("That isn't a branch or a pull request AgentOS fetches");
  if (!/^tr_[0-9a-f]{12}$/.test(triggerId)) throw new Error("No such trigger");
  const local = `refs/agent-os/triggers/${triggerId}`;
  try {
    await git(
      ["fetch", "--no-tags", "--quiet", "origin", `+${ref}:${local}`],
      dir
    );
  } catch (error) {
    throw new Error(plain(error));
  }
  const sha = (await git(["rev-parse", "--verify", local], dir)).trim();
  if (!/^[0-9a-f]{40}$/.test(sha))
    throw new Error("The commit couldn't be read");
  return sha;
}

/**
 * "Run checks" on a pull request's page: what a pull request trigger does,
 * by hand. Fetches refs/pull/<n>/head from origin into
 * refs/agent-os/pulls/<n> of the project's repository (kept so the commit
 * stays while a run takes it), and says which commit it is now
 */
export async function fetchPullHead(dir: string, n: number): Promise<string> {
  if (!Number.isInteger(n) || n < 1 || n > 999_999_999)
    throw new Error("That isn't a pull request number");
  const local = `refs/agent-os/pulls/${n}`;
  try {
    await git(
      [
        "fetch",
        "--no-tags",
        "--quiet",
        "origin",
        `+refs/pull/${n}/head:${local}`,
      ],
      dir
    );
  } catch (error) {
    throw new Error(plain(error));
  }
  const sha = (await git(["rev-parse", "--verify", local], dir)).trim();
  if (!/^[0-9a-f]{40}$/.test(sha))
    throw new Error("The commit couldn't be read");
  return sha;
}

/** The project's own last commit (a schedule runs it, never unsaved files) */
export async function localHead(dir: string): Promise<string> {
  let sha = "";
  try {
    sha = (await git(["rev-parse", "--verify", "HEAD^{commit}"], dir)).trim();
  } catch {
    throw new Error("This project's folder has no commit to run");
  }
  if (!/^[0-9a-f]{40}$/.test(sha))
    throw new Error("This project's folder has no commit to run");
  return sha;
}

/** A removed trigger's fetched ref goes too */
export async function dropTriggerRef(
  dir: string,
  triggerId: string
): Promise<void> {
  if (!/^tr_[0-9a-f]{12}$/.test(triggerId)) return;
  await git(
    ["update-ref", "-d", `refs/agent-os/triggers/${triggerId}`],
    dir
  ).catch(() => {});
}
