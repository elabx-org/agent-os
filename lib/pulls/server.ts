/**
 * Pull requests (Labs' "Pull requests"): reads the open pull requests of
 * every GitHub repository behind this server's projects, through gh
 * (lib/pulls/gh.ts), only when the owner's page asks. Nothing is polled in
 * the background and nothing is written to GitHub. Answers are kept a
 * short while in memory (lib/pulls/cache.ts). Server only, hub only.
 */

import { here } from "../backup/peer";
import { commandView } from "../commands/hub";
import { getFlag } from "../flags";
import { jobView } from "../jobs/hub";
import { codeOf, recentJobs } from "../jobs/store";
import { HUB_TARGET } from "../machine-marker";
import { getAllProjects } from "../projects";
import { commandToRun } from "../runs/sources/commands";
import { jobToRun } from "../runs/sources/jobs";
import type { RunView } from "../runs/types";
import { serverNameOr } from "../server-name";
import { commandsHere } from "../commands/switch";
import { viewOf as pipelineView } from "../pipelines/hub";
import { pipelinesOn } from "../pipelines/on";
import { stepRows } from "../pipelines/store";
import { readSource } from "../pipelines/triggers";
import { triggeredRunsFor } from "../pipelines/triggers-hub";
import { onKeys, viewFor } from "./autofix";
import { memory, TTL, writeRecords, type PullsMemory } from "./cache";
import { buildArgs, GH_LIMITS, runGh, type GhResult } from "./gh";
import {
  blockers,
  counts,
  localRunsFor,
  toItem,
  type ChatCandidate,
} from "./match";
import {
  logTail,
  parseCheckRuns,
  parseList,
  parseThreads,
  parseView,
  parseViewer,
  safeJson,
  trimDiff,
  type ParsedPull,
  type ParsedView,
} from "./parse";
import {
  machineCandidates,
  machineNotes,
  machineWords,
  mergeRepos,
  type ListedRepos,
  type MachineWait,
  type MachineWord,
} from "./machines";
import { hubSessions, knownRepos, sessionSlug } from "./remote";
import {
  COUNTS,
  slugKey,
  type GhProblem,
  type LocalRun,
  type PullCheckResponse,
  type PullCountResponse,
  type PullDiffResponse,
  type PullItem,
  type PullLocal,
  type PullRepo,
  type PullSheet,
  type PullsResponse,
  type PullThreadsResponse,
  type PullView,
  type PullViewResponse,
} from "./types";

/** This server's name, as Runs says it (lib/runs/server.ts hubName) */
function hubName(): string {
  const name = here().name;
  return name === serverNameOr(null) ? "This server" : name;
}

const hub = () => ({ id: HUB_TARGET, name: hubName() });

export type Viewer = { login: string | null; problem: GhProblem | null };

/** The signed-in GitHub user (also the "is gh ready" check) */
export async function viewer(mem: PullsMemory): Promise<Viewer> {
  const known = mem.viewer.get("me") as Viewer | undefined;
  if (known) return known;
  return mem.inflight.run("viewer", async () => {
    const r = await runGh(buildArgs.viewer(), GH_LIMITS.viewer);
    const login = r.ok ? parseViewer(safeJson(r.out)) : null;
    const v: Viewer = r.ok
      ? { login, problem: login ? null : "failed" }
      : { login: null, problem: r.problem };
    mem.viewer.set("me", v, v.problem ? TTL.viewerProblem : TTL.viewerOk);
    return v;
  });
}

type RepoList = { state: "ok" | GhProblem; pulls: ParsedPull[] };

async function repoList(
  mem: PullsMemory,
  slug: string,
  fresh: boolean
): Promise<RepoList> {
  const key = slugKey(slug);
  const known = mem.lists.peek(key);
  if (known && !(fresh && known.age >= TTL.freshGap))
    return known.value as RepoList;
  return mem.inflight.run(`list:${key}`, async () => {
    const r = await runGh(buildArgs.list(slug), GH_LIMITS.list);
    let list: RepoList;
    if (!r.ok) list = { state: r.problem, pulls: [] };
    else {
      const json = safeJson(r.out);
      list = Array.isArray(json)
        ? { state: "ok", pulls: parseList(json, slug) }
        : { state: "failed", pulls: [] };
    }
    // A problem is kept only as long as Refresh's gap
    mem.lists.set(key, list, list.state === "ok" ? TTL.list : TTL.freshGap);
    return list;
  });
}

/**
 * Hub chats that could be behind one of these pull requests, with the
 * repository each is in. Only a chat on one of their branches needs its
 * repository read (git); one with their exact link needs nothing.
 */
async function chatCandidates(
  pulls: Pick<ParsedPull, "branch" | "url" | "cross">[],
  words: readonly MachineWord[] = []
): Promise<ChatCandidate[]> {
  const branches = new Set(pulls.filter((p) => !p.cross).map((p) => p.branch));
  const urls = new Set(pulls.map((p) => p.url).filter(Boolean));
  // Linked machines' chats come after the hub's; matchChat prefers the hub's
  const fromMachines = machineCandidates(words, branches, urls);
  const sessions = hubSessions().filter(
    (s) =>
      (s.branch_name && branches.has(s.branch_name)) ||
      (s.pr_url && urls.has(s.pr_url))
  );
  if (!sessions.length) return fromMachines;
  const projects = new Map(getAllProjects().map((p) => [p.id, p]));
  const fromHub = await Promise.all(
    sessions.map(async (s) => ({
      sessionId: s.id,
      name: s.name,
      agent: s.agent_type,
      slug:
        s.branch_name && branches.has(s.branch_name)
          ? await sessionSlug(s, projects.get(s.project_id ?? "")).catch(
              () => null
            )
          : null,
      branch: s.branch_name,
      prUrl: s.pr_url,
      live: !s.settled_at && !s.moved_to,
      updatedAt: Date.parse(
        /Z$|[+-]\d\d:?\d\d$/.test(s.updated_at)
          ? s.updated_at
          : `${s.updated_at.replace(" ", "T")}Z`
      ),
    }))
  );
  return [...fromHub, ...fromMachines];
}

/**
 * The hub's repositories, then those only linked machines' projects name
 * (lib/pulls/machines.ts), with what each machine said
 */
async function allRepos(
  wait: MachineWait
): Promise<{ known: ListedRepos; words: MachineWord[] }> {
  const [hubRepos, words] = await Promise.all([
    knownRepos(),
    machineWords(wait),
  ]);
  return { known: mergeRepos(hubRepos, words), words };
}

const noCounts = { all: 0, mine: 0, review: 0, failing: 0, needYou: 0 };

/** GET /api/pulls: every open pull request of every known repository */
export async function listPulls(opts: {
  fresh: boolean;
}): Promise<PullsResponse> {
  const mem = memory();
  const now = Date.now();
  const empty = (state: PullsResponse["state"]): PullsResponse => ({
    state,
    viewer: null,
    repos: [],
    pulls: [],
    counts: noCounts,
    fetchedAt: now,
    notes: { noGithub: 0, reposLeftOut: 0, pullsLeftOut: 0 },
  });
  if (opts.fresh) {
    // Refresh asks again about the sign-in too, once past the gap
    const v = mem.viewer.peek("me");
    if (v && v.age >= TTL.freshGap) mem.viewer.delete("me");
  }
  const me = await viewer(mem);
  if (
    me.problem === "gh_missing" ||
    me.problem === "signed_out" ||
    me.problem === "rate_limited"
  )
    return empty(me.problem);
  const { known, words } = await allRepos(opts.fresh ? "refresh" : "list");
  if (!known.repos.length) {
    const r = empty("no_repos");
    r.notes.noGithub = known.noGithub;
    r.machines = machineNotes(words);
    return r;
  }
  const lists = await Promise.all(
    known.repos.map((r) => repoList(mem, r.slug, opts.fresh))
  );
  const candidates = await chatCandidates(
    lists.flatMap((l) => l.pulls),
    words
  );
  const h = hub();
  const repos: PullRepo[] = [];
  const pulls: PullItem[] = [];
  let pullsLeftOut = 0;
  const autofixOn = autofixKeys();
  known.repos.forEach((r, i) => {
    const list = lists[i];
    const items = list.pulls
      .map((p) => withChip(toItem(p, me.login, candidates, h), autofixOn))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const room = Math.max(0, COUNTS.total - pulls.length);
    pulls.push(...items.slice(0, room));
    pullsLeftOut += Math.max(0, items.length - room);
    repos.push({
      slug: r.slug,
      label: r.label,
      projects: r.projects,
      state: list.state,
      count: items.length,
      ...(r.machine ? { machine: r.machine } : {}),
      ...(r.alsoOn?.length ? { alsoOn: r.alsoOn } : {}),
    });
  });
  const c = counts(pulls);
  mem.counts = {
    needYou: c.needYou,
    review: c.review,
    failing: c.failing,
    at: now,
  };
  return {
    state: "ok",
    viewer: me.login,
    repos,
    pulls,
    counts: c,
    fetchedAt: now,
    notes: {
      noGithub: known.noGithub,
      reposLeftOut: known.reposLeftOut,
      pullsLeftOut,
    },
    machines: machineNotes(words),
  };
}

/** Pull requests auto-fix is on for; none when its table can't be read */
function autofixKeys(): Set<string> {
  try {
    return onKeys();
  } catch (error) {
    console.error("[pulls] auto-fix:", error);
    return new Set();
  }
}

function withChip(item: PullItem, on: Set<string>): PullItem {
  return on.has(`${slugKey(item.repo)}#${item.number}`)
    ? { ...item, autofix: true }
    : item;
}

/** The auto-fix part of one pull request's page */
export function autofixFacts(pull: PullItem, prState: PullView["prState"]) {
  return {
    pull,
    open: prState === undefined || prState === "open",
    allowed: commandsHere(),
    pollerOn: getFlag("prPoller"),
  };
}

/** GET /api/pulls/count: the last list's numbers; never asks GitHub */
export function pullCount(): PullCountResponse {
  const c = memory().counts;
  return c
    ? { known: true, ...c }
    : { known: false, needYou: 0, review: 0, failing: 0, at: null };
}

export type ViewRead =
  | { ok: true; view: ParsedView }
  | { ok: false; problem: GhProblem };

async function readView(
  mem: PullsMemory,
  slug: string,
  n: number
): Promise<ViewRead> {
  const key = `${slugKey(slug)}#${n}`;
  const known = mem.views.get(key) as ViewRead | undefined;
  if (known) return known;
  return mem.inflight.run(`view:${key}`, async () => {
    const r = await runGh(buildArgs.view(slug, n), GH_LIMITS.view);
    const view = r.ok ? parseView(safeJson(r.out), slug) : null;
    const out: ViewRead = view
      ? { ok: true, view }
      : { ok: false, problem: r.ok ? "failed" : r.problem };
    if (out.ok) mem.views.set(key, out, TTL.view);
    return out;
  });
}

async function readThreads(
  mem: PullsMemory,
  slug: string,
  n: number
): Promise<PullThreadsResponse> {
  const key = `${slugKey(slug)}#${n}`;
  const known = mem.threads.get(key) as PullThreadsResponse | undefined;
  if (known) return known;
  return mem.inflight.run(`threads:${key}`, async () => {
    const r = await runGh(buildArgs.threads(slug, n), GH_LIMITS.threads);
    const parsed = r.ok ? parseThreads(safeJson(r.out)) : null;
    const out: PullThreadsResponse = parsed
      ? { state: "ok", ...parsed }
      : { state: r.ok ? "failed" : r.problem };
    if (out.state === "ok") mem.threads.set(key, out, TTL.threads);
    return out;
  });
}

/** One pull request as GitHub said it, from the short-lived copy */
export function viewOf(slug: string, n: number): Promise<ViewRead> {
  return readView(memory(), slug, n);
}

/**
 * Runs the hub sent (jobs and command runs) on this commit, or its chat's
 * latest; first, pipeline runs a trigger started for this pull request's
 * commit (Labs' Pipeline triggers), whose steps then aren't listed again
 */
export function localRuns(
  headSha: string,
  chatId: string | null,
  number: number
): PullLocal {
  if (!getFlag("runs")) return { state: "off" };
  const projectNames = new Map(getAllProjects().map((p) => [p.id, p.name]));
  const h = hub();
  const runs: LocalRun[] = [];
  const steps = new Set<string>();
  if (pipelinesOn()) {
    for (const row of triggeredRunsFor(headSha.toLowerCase())) {
      const source = readSource(row.source);
      // Its own pull request's, or a push of the same commit
      if (source?.pr !== undefined && source.pr !== number) continue;
      const run = pipelineView(row.id, { hub: h, projectNames });
      if (!run) continue;
      for (const s of stepRows(row.id)) if (s.cmd_id) steps.add(s.cmd_id);
      runs.push({
        id: run.id,
        title: run.title,
        machine: run.machine.name,
        state: run.state,
        startedAt: run.startedAt,
        durationMs: run.durationMs,
        unsaved: 0,
        ...(source ? { trigger: source.text } : {}),
      });
    }
  }
  const rows = recentJobs("sent", { kind: "any", limit: 200 }).filter(
    (r) => !steps.has(r.id)
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const found = localRunsFor(
    rows.map((r) => ({
      id: r.id,
      head: codeOf(r)?.head ?? null,
      originSession: r.origin_session,
      createdAt: r.created_at,
    })),
    headSha,
    chatId
  );
  const match = runs.length ? "commit" : found.match;
  for (const id of found.ids) {
    if (runs.length >= 5) break;
    const row = byId.get(id)!;
    let run: RunView | null = null;
    if (row.kind === "command") {
      const v = commandView(id);
      run = v ? commandToRun(v, projectNames, h) : null;
    } else {
      const v = jobView(id);
      run = v ? jobToRun(v, projectNames) : null;
    }
    if (!run) continue;
    runs.push({
      id: run.id,
      title: run.title,
      machine: run.machine.name,
      state: run.state,
      startedAt: run.startedAt,
      durationMs: run.durationMs,
      unsaved: codeOf(row)?.unsaved ?? 0,
    });
  }
  return { state: "ok", match: runs.length ? match : null, runs };
}

/** GET /api/pulls/view: one pull request in full */
export async function pullView(
  slug: string,
  n: number
): Promise<PullViewResponse> {
  const mem = memory();
  const [read, threads, me, words] = await Promise.all([
    readView(mem, slug, n),
    readThreads(mem, slug, n),
    viewer(mem),
    machineWords("known"),
  ]);
  if (!read.ok) return { state: read.problem };
  const candidates = await chatCandidates([read.view.pull], words);
  const v = read.view;
  const pull = withChip(
    toItem(v.pull, me.login, candidates, hub()),
    autofixKeys()
  );
  const threadCounts =
    threads.state === "ok"
      ? { open: threads.open, total: threads.total }
      : null;
  const b = blockers(v, threadCounts?.open ?? null);
  return {
    state: "ok",
    pull,
    body: v.body,
    bodyCut: v.bodyCut,
    additions: v.additions,
    deletions: v.deletions,
    changedFiles: v.changedFiles,
    files: v.files,
    filesLeftOut: v.filesLeftOut,
    commits: v.commits,
    commitsLeftOut: v.commitsLeftOut,
    checks: v.checks,
    blockers: b.blockers,
    cleanMerge: b.cleanMerge,
    threads: threadCounts,
    local: localRuns(pull.headSha, pull.chat?.sessionId ?? null, pull.number),
    ...prStateOf(v.state),
    fromAgentOS: writeRecords(slug, n),
    autofix: viewFor(autofixFacts(pull, prStateOf(v.state).prState)),
  };
}

function prStateOf(state: string): Pick<PullView, "prState"> {
  if (state === "OPEN") return { prState: "open" };
  if (state === "CLOSED") return { prState: "closed" };
  if (state === "MERGED") return { prState: "merged" };
  return {};
}

/** GET /api/pulls/threads */
export function pullThreads(
  slug: string,
  n: number
): Promise<PullThreadsResponse> {
  return readThreads(memory(), slug, n);
}

/** GET /api/pulls/diff: read when the Changes tab opens, capped */
export async function pullDiff(
  slug: string,
  n: number
): Promise<PullDiffResponse> {
  const mem = memory();
  const read = await readView(mem, slug, n);
  if (!read.ok) return { state: read.problem };
  const head = read.view.pull.headSha;
  const key = `${slugKey(slug)}#${n}@${head}`;
  const known = mem.diffs.get(key) as PullDiffResponse | undefined;
  if (known) return known;
  return mem.inflight.run(`diff:${key}`, async () => {
    const r = await runGh(buildArgs.diff(slug, n), GH_LIMITS.diff);
    if (!r.ok) return { state: r.problem };
    const d = trimDiff(r.out, r.cut);
    const files = Math.max(d.files, read.view.changedFiles);
    const out: PullDiffResponse = {
      state: "ok",
      text: d.text,
      cut: d.cut || d.shownFiles < files,
      files,
      shownFiles: d.shownFiles,
      hidden: d.hidden,
    };
    mem.diffs.set(key, out, TTL.diff);
    return out;
  });
}

function logState(r: GhResult): "none" | "no_access" {
  return !r.ok && (r.http === 403 || r.http === 401) ? "no_access" : "none";
}

/** GET /api/pulls/check: one check on the head commit, with its log's end */
export async function pullCheck(
  slug: string,
  n: number,
  name: string
): Promise<PullCheckResponse> {
  const mem = memory();
  const read = await readView(mem, slug, n);
  if (!read.ok) return { state: read.problem };
  const head = read.view.pull.headSha;
  const key = `${slugKey(slug)}#${n}@${head}#${name}`;
  const known = mem.checks.get(key) as PullCheckResponse | undefined;
  if (known) return known;
  return mem.inflight.run(`check:${key}`, async () => {
    const r = await runGh(buildArgs.checkRuns(slug, head), GH_LIMITS.checkRuns);
    if (!r.ok) return { state: r.problem };
    const runs = parseCheckRuns(safeJson(r.out), slug).filter(
      (c) => c.name === name
    );
    const run = runs.find((c) => c.state === "failed") ?? runs[0];
    let out: PullCheckResponse;
    if (!run) {
      // A commit status (not a check run): what the rollup said is all there is
      const status = read.view.checks.find((c) => c.name === name);
      if (!status) return { state: "failed" };
      out = {
        state: "ok",
        name,
        checkState: status.state,
        title: null,
        summary: status.description,
        tail: [],
        log: "not_actions",
      };
    } else if (!run.actions) {
      out = {
        state: "ok",
        name,
        checkState: run.state,
        title: run.title,
        summary: run.summary,
        tail: [],
        log: "not_actions",
      };
    } else {
      const log = await runGh(buildArgs.log(slug, run.id), GH_LIMITS.log);
      const tail = log.ok ? logTail(log.out) : [];
      out = {
        state: "ok",
        name,
        checkState: run.state,
        title: run.title,
        summary: run.summary,
        tail,
        log: log.ok ? (tail.length ? "ok" : "none") : logState(log),
      };
    }
    mem.checks.set(key, out, TTL.check);
    return out;
  });
}

/** The known repositories by key, for checking what a route was asked */
export async function knownSlugs(): Promise<Map<string, string>> {
  const { known } = await allRepos("known");
  return new Map(known.repos.map((r) => [slugKey(r.slug), r.slug]));
}

/**
 * Where a repository is known from when only a linked machine's project
 * names it (shown in the confirm sheet); null for the hub's own
 */
export async function repoSource(slug: string): Promise<PullSheet["source"]> {
  const { known } = await allRepos("known");
  const r = known.repos.find((k) => slugKey(k.slug) === slugKey(slug));
  if (!r?.machine) return null;
  return {
    machine: r.machine.name,
    project: r.label,
    ...(r.alsoOn?.length ? { alsoOn: r.alsoOn } : {}),
  };
}
