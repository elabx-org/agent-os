/**
 * Which GitHub repositories the hub's projects and chats live in, from
 * each folder's `origin` remote. A remote URL is reduced to owner/name at
 * once: the URL (and any token inside it) is never kept, logged or
 * returned. Server only, except parseGithubSlug (pure).
 */

import { execFile } from "child_process";
import os from "os";
import { getDb, queries, type Project, type Session } from "../db";
import { gitCommonDir } from "../git-common-dir";
import { getAllProjects, getProjectRepositories } from "../projects";
import { memory, TTL } from "./cache";
import { parseGithubSlug } from "./slug";
import { COUNTS, slugKey } from "./types";

export { parseGithubSlug };

const expand = (dir: string) => dir.replace(/^~(?=$|\/)/, os.homedir());

/** The GitHub repository a folder's origin points at, or null */
export function remoteSlug(dir: string): Promise<string | null> {
  return memory().git.run(() => readRemote(dir));
}

function readRemote(dir: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-c", "core.fsmonitor=false", "remote", "get-url", "origin"],
      { cwd: dir, timeout: 5000, maxBuffer: 64 * 1024, windowsHide: true },
      (error, stdout) => {
        resolve(error ? null : parseGithubSlug(String(stdout).split("\n")[0]));
      }
    );
  });
}

export interface KnownRepo {
  slug: string;
  label: string;
  projects: { id: string; name: string }[];
}

export interface KnownRepos {
  repos: KnownRepo[];
  /** Projects with no GitHub remote in any of their folders */
  noGithub: number;
  /** Repositories past the first 40 */
  reposLeftOut: number;
}

/** Each hub project's folders: its own and its extra repositories */
function projectFolders(p: Project): string[] {
  const dirs = [p.working_directory];
  try {
    for (const r of getProjectRepositories(p.id)) dirs.push(r.path);
  } catch {
    // A project without extra repositories
  }
  return [...new Set(dirs.filter(Boolean).map(expand))];
}

/** The GitHub repositories behind this server's projects, cached 60s */
export async function knownRepos(): Promise<KnownRepos> {
  const mem = memory();
  const cached = mem.repos.get("all") as KnownRepos | undefined;
  if (cached) return cached;
  return mem.inflight.run("repos", async () => {
    const projects = getAllProjects().filter((p) => !p.is_uncategorized);
    const bySlug = new Map<string, KnownRepo>();
    let noGithub = 0;
    for (const p of projects) {
      const slugs = (
        await Promise.all(projectFolders(p).map((d) => remoteSlug(d)))
      ).filter((s): s is string => !!s);
      if (!slugs.length) noGithub++;
      for (const slug of slugs) {
        const key = slugKey(slug);
        const known = bySlug.get(key);
        if (known) {
          if (!known.projects.some((q) => q.id === p.id))
            known.projects.push({ id: p.id, name: p.name });
        } else {
          bySlug.set(key, {
            slug,
            label: p.name,
            projects: [{ id: p.id, name: p.name }],
          });
        }
      }
    }
    const all = [...bySlug.values()];
    const result: KnownRepos = {
      repos: all.slice(0, COUNTS.repos),
      noGithub,
      reposLeftOut: Math.max(0, all.length - COUNTS.repos),
    };
    mem.repos.set("all", result, TTL.repos);
    return result;
  });
}

/** The folder a session's branch lives in (as lib/pr-poller.ts sessionRepoDir) */
export function sessionRepoDir(
  session: Pick<Session, "worktree_path" | "working_directory">,
  project: Pick<Project, "working_directory"> | null | undefined
): string | null {
  const own = session.working_directory;
  const dir =
    session.worktree_path ||
    (own && own !== "~" ? own : null) ||
    project?.working_directory ||
    own;
  return dir ? expand(dir) : null;
}

/**
 * The GitHub repository a session's branch is in. A folder's repository is
 * kept 10 minutes, a repository's remote 60s; callers asking about the same
 * folder or repository at once share one git, and at most 4 git run at once
 */
export async function sessionSlug(
  session: Session,
  project: Project | undefined
): Promise<string | null> {
  const dir = sessionRepoDir(session, project);
  if (!dir) return null;
  const mem = memory();
  const knownCommon = mem.sessionSlugs.peek(`common:${dir}`);
  const common = knownCommon
    ? knownCommon.value
    : await mem.inflight.run(`common:${dir}`, async () => {
        const c = await mem.git.run(() => gitCommonDir(dir));
        mem.sessionSlugs.set(`common:${dir}`, c, TTL.commonDir);
        return c;
      });
  if (!common) return null;
  const known = mem.sessionSlugs.peek(`repo:${common}`);
  if (known) return known.value;
  return mem.inflight.run(`repo:${common}`, async () => {
    const slug = await remoteSlug(common);
    mem.sessionSlugs.set(`repo:${common}`, slug, TTL.sessionSlug);
    return slug;
  });
}

/** Every chat on this server, as the database has it */
export function hubSessions(): Session[] {
  return queries.getAllSessions(getDb()).all() as Session[];
}
