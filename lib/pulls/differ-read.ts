/**
 * GET /api/pulls/differ: what both sides report when a pull request's
 * GitHub checks and a local run on its head commit ended differently. One
 * read of the commit's check runs and of up to six Actions jobs (their
 * runner labels and steps), and the local run as AgentOS keeps it (its
 * machine, its commit, its pipeline steps). Kept a short while; asked only
 * when the page sees the two results differ. Server only, hub only.
 */

import os from "os";
import { machineById } from "../link/store";
import { HUB_TARGET } from "../machine-marker";
import { viewOf as pipelineView } from "../pipelines/hub";
import { context } from "../runs/server";
import { memory, TTL } from "./cache";
import {
  differenceLines,
  differingRun,
  platformFacts,
  runnerFacts,
  stepResultOf,
  type SideFacts,
  type SideStep,
} from "./differ";
import { buildArgs, GH_LIMITS, runGh } from "./gh";
import { parseCheckRuns, parseJob, safeJson, type ParsedJob } from "./parse";
import { localRuns, viewOf } from "./server";
import { slugKey, type LocalRun, type PullDifferResponse } from "./types";

/** At most this many Actions jobs are read for one note */
export const JOBS_READ_MAX = 6;

const same = <T>(values: T[]): T | null =>
  values.length && values.every((v) => v === values[0]) ? values[0] : null;

function githubSide(
  jobs: ParsedJob[],
  result: "passed" | "failed",
  head: string
): SideFacts {
  if (!jobs.length)
    return {
      name: "GitHub",
      result,
      commit: head,
      os: null,
      arch: null,
      versions: null,
      steps: null,
    };
  const facts = jobs.map((j) => runnerFacts(j.labels));
  const steps: SideStep[] = [];
  for (const j of jobs)
    for (const s of j.steps)
      steps.push({
        name: s.name,
        state: stepResultOf(s.state),
        ...(jobs.length > 1 ? { group: j.name } : {}),
      });
  const commits = jobs.map((j) => j.headSha);
  return {
    name: "GitHub",
    result,
    commit: same(commits) ?? null,
    os: same(facts.map((f) => f.os)),
    arch: same(facts.map((f) => f.arch)),
    versions: null,
    steps,
  };
}

function localSide(run: LocalRun, head: string): SideFacts {
  const result = run.state === "passed" ? "passed" : "failed";
  const cut = run.id.indexOf(":");
  const kind = run.id.slice(0, cut);
  const id = run.id.slice(cut + 1);
  let machineId: string | null = null;
  let commit: string | null = head;
  let steps: SideStep[] | null = null;
  if (kind === "pipeline" && id) {
    const v = pipelineView(id, context());
    if (v?.pipeline) {
      machineId = v.machine.id;
      commit = v.pipeline.codeFrom.commit ?? v.pipeline.code?.head ?? head;
      steps = v.pipeline.steps.map((s) => ({
        name: s.name,
        state: stepResultOf(s.state),
      }));
    }
  }
  const where =
    machineId === HUB_TARGET
      ? platformFacts(process.platform, os.arch())
      : machineId
        ? platformFacts(machineById(machineId)?.platform ?? null, null)
        : { os: null, arch: null };
  return {
    name: run.machine,
    result,
    commit,
    os: where.os,
    arch: where.arch,
    versions: null,
    steps,
  };
}

export async function pullDiffer(
  slug: string,
  n: number
): Promise<PullDifferResponse> {
  const read = await viewOf(slug, n);
  if (!read.ok) return { state: read.problem };
  const v = read.view;
  const head = v.pull.headSha;
  const run = differingRun(v.checks, localRuns(head, null, n));
  if (!run) return { state: "ok", differ: false, lines: [], local: null };
  const mem = memory();
  const key = `${slugKey(slug)}#${n}@${head}#differ:${run.id}:${run.state}`;
  const known = mem.checks.get(key) as PullDifferResponse | undefined;
  if (known) return known;
  return mem.inflight.run(`differ:${key}`, async () => {
    const r = await runGh(buildArgs.checkRuns(slug, head), GH_LIMITS.checkRuns);
    if (!r.ok) return { state: r.problem };
    const jobs: ParsedJob[] = [];
    for (const c of parseCheckRuns(safeJson(r.out), slug)) {
      if (!c.actions || c.state === "running") continue;
      if (jobs.length >= JOBS_READ_MAX) break;
      const j = await runGh(buildArgs.job(slug, c.id), GH_LIMITS.job);
      const job = j.ok ? parseJob(safeJson(j.out)) : null;
      if (job) jobs.push(job);
    }
    const ghResult = run.state === "passed" ? "failed" : "passed";
    const lines = differenceLines(
      githubSide(jobs, ghResult, head),
      localSide(run, head)
    );
    const out: PullDifferResponse = {
      state: "ok",
      differ: true,
      lines,
      local: { id: run.id, title: run.title, machine: run.machine },
    };
    mem.checks.set(key, out, TTL.check);
    return out;
  });
}
