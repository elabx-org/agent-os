/**
 * "Run checks on <machine>" on a pull request's page: the owner starts one
 * of the project's saved, approved pipelines on the pull request's head
 * commit, as a clean checkout of it on the pipeline's machine, exactly as
 * a pull request trigger would (lib/pipelines/triggers-hub.ts): the head
 * is fetched from origin's refs/pull/<n>/head into the project's own
 * repository, and the run takes that commit. Never a fork's code: a pull
 * request from a fork is refused before anything is fetched. Nothing is
 * written to GitHub. Server only, hub only.
 */

import { getDb, queries } from "../db";
import { getFlag } from "../flags";
import { listFor, startForPull } from "../pipelines/hub";
import { pipelinesOn, PipelineRefused } from "../pipelines/on";
import { context } from "../runs/server";
import { buildArgs, GH_LIMITS, runGh } from "./gh";
import { parseView, safeJson } from "./parse";
import { RUN_CHECKS_WORDS } from "./run-checks-words";
import { expandHome } from "../transcript-locate";
import { knownRepos, remoteSlug } from "./remote";
import { viewOf } from "./server";
import {
  slugKey,
  type PullPipelinesResponse,
  type RunChecksBody,
  type RunChecksPipeline,
  type RunChecksResult,
} from "./types";

const lastKey = (projectId: string) => `pulls.runChecks.${projectId}`;

/** The pipeline last started from a pull request's page, by project */
export function lastPick(projectId: string): string | null {
  try {
    const row = queries.getPreference(getDb()).get(lastKey(projectId)) as
      | { value: string }
      | undefined;
    const v = row ? (JSON.parse(row.value) as unknown) : null;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

function rememberPick(projectId: string, file: string): void {
  try {
    queries
      .upsertPreference(getDb())
      .run(lastKey(projectId), JSON.stringify(file));
  } catch (error) {
    console.error("[pulls] run checks: couldn't keep the pick", error);
  }
}

/** A project's own folder on this server, or null */
function folderOf(projectId: string): string | null {
  const project = queries.getProject(getDb()).get(projectId) as
    | { working_directory: string | null }
    | undefined;
  return project?.working_directory
    ? expandHome(project.working_directory)
    : null;
}

/**
 * The projects on this server whose own folder is this repository (a
 * pipeline runs the project's folder's code, so a project that only has
 * it as an extra repository doesn't count)
 */
export async function projectsOf(
  slug: string
): Promise<{ id: string; name: string }[]> {
  const { repos } = await knownRepos();
  const named =
    repos.find((r) => slugKey(r.slug) === slugKey(slug))?.projects ?? [];
  const own: { id: string; name: string }[] = [];
  for (const p of named) {
    const dir = folderOf(p.id);
    const at = dir ? await remoteSlug(dir) : null;
    if (at && slugKey(at) === slugKey(slug)) own.push(p);
  }
  return own;
}

/** GET /api/pulls/pipelines: what "Run checks" can start for this one */
export async function pullPipelines(
  slug: string,
  n: number
): Promise<PullPipelinesResponse> {
  if (!getFlag("runs") || !pipelinesOn()) return { state: "off" };
  const read = await viewOf(slug, n);
  if (!read.ok) return { state: read.problem };
  const { pull, state } = read.view;
  const projects = await projectsOf(slug);
  const pipelines: RunChecksPipeline[] = [];
  const last: Record<string, string> = {};
  let notApproved = 0;
  for (const p of projects) {
    let list: ReturnType<typeof listFor>;
    try {
      list = listFor({ user: true, project: p.id });
    } catch {
      continue;
    }
    const pick = lastPick(p.id);
    if (pick) last[p.id] = pick;
    for (const item of list.pipelines) {
      if (!item.name || item.error) continue;
      if (item.approval !== "approved") {
        notApproved++;
        continue;
      }
      pipelines.push({
        project: { id: p.id, name: p.name },
        file: item.file,
        name: item.name,
        hash: item.hash,
        machine: { name: item.machine.name, id: item.machine.id },
        why: item.machine.why,
      });
    }
  }
  return {
    state: "ok",
    headSha: pull.headSha,
    fork: pull.cross,
    open: state === "OPEN",
    pipelines,
    notApproved,
    projects,
    last,
  };
}

export interface RunChecksDeps {
  /** Fetches the pull request's head into the project's repository */
  fetchHead(dir: string, n: number): Promise<string>;
  /** The projects on this server behind the repository */
  projects(slug: string): Promise<{ id: string; name: string }[]>;
}

const liveDeps: RunChecksDeps = {
  fetchHead: async (dir, n) =>
    (await import("../pipelines/triggers-git")).fetchPullHead(dir, n),
  projects: projectsOf,
};

export interface RunChecksAnswer {
  status: number;
  body: RunChecksResult | { error: string };
}

const refused = (line: string, status = 200): RunChecksAnswer => ({
  status,
  body: { state: "refused", line },
});

/**
 * POST /api/pulls/run-checks, after the guards and the body check: a
 * fresh read of the pull request (open, not a fork, the head the page
 * showed), the head fetched as a trigger fetches it, then the pipeline
 * started at that commit
 */
export async function runChecks(
  body: RunChecksBody,
  known: ReadonlyMap<string, string>,
  deps: RunChecksDeps = liveDeps
): Promise<RunChecksAnswer> {
  const slug = known.get(slugKey(body.repo));
  if (!slug)
    return {
      status: 404,
      body: { error: "Not one of your projects' repositories" },
    };
  if (!getFlag("runs") || !pipelinesOn())
    return refused(RUN_CHECKS_WORDS.off, 409);
  // Fresh: never the cache
  const r = await runGh(buildArgs.view(slug, body.number), GH_LIMITS.view);
  const fresh = r.ok ? parseView(safeJson(r.out), slug) : null;
  if (!fresh) return refused(RUN_CHECKS_WORDS.readFailed);
  if (fresh.pull.cross) return refused(RUN_CHECKS_WORDS.fork, 403);
  if (fresh.state !== "OPEN") return refused(RUN_CHECKS_WORDS.closed, 409);
  if (fresh.pull.headSha !== body.head)
    return refused(RUN_CHECKS_WORDS.moved, 409);
  const projects = await deps.projects(slug);
  if (!projects.some((p) => p.id === body.project))
    return refused(RUN_CHECKS_WORDS.noProject, 404);
  const dir = folderOf(body.project);
  if (!dir) return refused(RUN_CHECKS_WORDS.noProject, 404);
  let commit: string;
  try {
    commit = await deps.fetchHead(dir, body.number);
  } catch (error) {
    const why = error instanceof Error ? error.message.slice(0, 200) : "";
    return refused(
      `AgentOS couldn't fetch the pull request's commit${why ? `: ${why}` : ""}.`,
      409
    );
  }
  // GitHub's copy moved on between the read and the fetch
  if (commit !== body.head) return refused(RUN_CHECKS_WORDS.moved, 409);
  try {
    const view = startForPull(
      {
        project: body.project,
        file: body.file,
        hash: body.hash,
        commit,
        pr: body.number,
      },
      context()
    );
    rememberPick(body.project, body.file);
    console.log("[pulls] run checks: started");
    return {
      status: 200,
      body: {
        state: "started",
        runId: view.id,
        line: `Started ${view.title} on ${view.machine.name}.`,
      },
    };
  } catch (error) {
    if (error instanceof PipelineRefused) {
      if (error.message === "not_found")
        return refused(RUN_CHECKS_WORDS.off, 409);
      return refused(error.message, error.status);
    }
    throw error;
  }
}
