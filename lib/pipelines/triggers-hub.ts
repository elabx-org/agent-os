/**
 * Pipeline triggers on the hub: the owner's triggers of a saved pipeline
 * (adding, changing, turning on and off, removing, the runs-an-hour), and
 * the pass that fires them, called by lib/pipelines/triggers-loop.ts. The
 * world comes in as deps so the tests drive it with fakes.
 *
 * What it holds to: only the owner's routes reach the changes here (a chat
 * never; the pipeline file never carries triggers); a run starts only
 * through startTriggered (lib/pipelines/hub.ts), which runs the file only
 * while it is a version the owner approved, on the machine the file names,
 * under every command-run guard; a push or a pull request runs its own
 * commit, fetched into the project's repository, not the folder as it is.
 * A schedule's due slot uses the automations' rules (one late slot at
 * most, a wait of up to 2 hours for an offline machine or the cap, then a
 * skip); a commit waits and is skipped the same way. Three failed runs in
 * a row pause the trigger, with a notice. Hub only. Server only.
 */

import { decideDue, afterRun, serverTimeZone } from "../automations/rules";
import { tellOwner } from "../automations/server";
import { findCommandTarget, whyNotCommand } from "../commands/hub";
import { HERE } from "../commands/types";
import { getDb, queries, type Project } from "../db";
import { getFlag } from "../flags";
import { linkHub } from "../link/server";
import { readRunNotify } from "../runs/notify";
import type { RunView } from "../runs/types";
import { expandHome } from "../transcript-locate";
import { readOne } from "./files";
import { parsePipeline } from "./format";
import { ownerProject, startTriggered, type ViewContext } from "./hub";
import { pipelinesOn, PipelineRefused } from "./on";
import * as plStore from "./store";
import * as store from "./triggers-store";
import { PIPELINE_REFUSALS as R, SLUG, type PipelineRunRow } from "./types";
import {
  PER_HOUR_DEFAULT,
  TRIGGER_ID,
  TRIGGER_WORDS as W,
  TRIGGERS_MAX,
  branchKey,
  branchMatches,
  capLeft,
  capLine,
  cleanPerHour,
  cleanTriggerSpec,
  decideEvent,
  lateLine,
  mergePending,
  nextSlot,
  observe,
  pullKey,
  readSource,
  sourceText,
  stateOf,
  triggerText,
  type Observed,
  type PendingEvent,
  type TriggerSource,
  type TriggerSpec,
  type TriggerView,
  type TriggersResponse,
} from "./triggers";
import type { Heads, OpenPull } from "./triggers-git";

/** Pipelines on, and Labs' Pipeline triggers */
export const triggersOn = () => pipelinesOn() && getFlag("pipelineTriggers");

/** How often a project's remote is read at most; AGENTOS_TRIGGERS_POLL_MS shortens it for a test */
export function pollMs(): number {
  const raw = Number(process.env.AGENTOS_TRIGGERS_POLL_MS);
  return Number.isFinite(raw) && raw >= 1000 ? Math.min(raw, 600_000) : 60_000;
}

const getProject = (id: string) =>
  (queries.getProject(getDb()).get(id) as Project | undefined) ?? null;
const folderOf = (p: Project) =>
  p.working_directory ? expandHome(p.working_directory) : null;

// ---- what the remote said, once a minute per project at most ----

interface Looked<T> {
  at: number;
  value: T | string;
}

const shared = globalThis as typeof globalThis & {
  __agentosTriggerLooks?: {
    heads: Map<string, Looked<Heads>>;
    pulls: Map<string, Looked<OpenPull[]>>;
  };
};
const looks = () =>
  (shared.__agentosTriggerLooks ??= { heads: new Map(), pulls: new Map() });

/** For tests: forget what the remotes said */
export function forgetLooks(): void {
  looks().heads.clear();
  looks().pulls.clear();
}

/** The default branch last read for a project, when known */
export function knownDefaultBranch(projectId: string): string | null {
  const v = looks().heads.get(projectId)?.value;
  return v && typeof v !== "string" ? v.defaultBranch : null;
}

async function cached<T>(
  map: Map<string, Looked<T>>,
  key: string,
  now: number,
  every: number,
  read: () => Promise<T | string>
): Promise<T | string> {
  const was = map.get(key);
  if (was && now - was.at < every) return was.value;
  const value = await read().catch(() => "Couldn't reach the project's remote");
  map.set(key, { at: now, value });
  return value;
}

// ---- the owner's changes ----

function pipelineOf(projectId: unknown, file: unknown) {
  const project = ownerProject(projectId);
  if (typeof file !== "string" || !SLUG.test(file))
    throw new PipelineRefused(R.bad_file, 400);
  const got = readOne(folderOf(project), file);
  if (got.folder !== "ok")
    throw new PipelineRefused(
      got.folder === "missing" ? R.folder_missing : R.folder_refused,
      409
    );
  if (!got.file) throw new PipelineRefused(R.no_pipeline, 404);
  return { project, file, read: got.file };
}

function isApprovedRead(
  projectId: string,
  file: string,
  read: { hash: string; error: string | null } | null
): boolean {
  return !!read && !!read.hash && !read.error
    ? plStore.isApproved(projectId, file, read.hash)
    : false;
}

function viewOf(t: store.Trigger, approved: boolean): TriggerView {
  const r = t.row;
  const spec = t.spec;
  const last = r.last_run ? plStore.runRow(r.last_run) : null;
  const view: TriggerView = {
    id: r.id,
    spec: spec ?? { kind: "push", branch: null },
    text: spec
      ? triggerText(spec, knownDefaultBranch(r.project_id))
      : "A trigger AgentOS can't read",
    on: r.enabled === 1,
    state: stateOf({
      enabled: r.enabled === 1,
      pausedWhy: r.paused_why,
      approved,
    }),
    pausedWhy: r.paused_why,
    waitWhy: r.enabled === 1 ? r.wait_why : null,
    nextAt: r.enabled === 1 && spec?.kind === "schedule" ? r.next_at : null,
    firedAt: r.fired_at,
    lastRun: last
      ? { id: `pipeline:${last.id}`, number: last.number, state: last.state }
      : null,
    lastLine: r.last_line,
    pollError: r.enabled === 1 ? r.poll_error : null,
    waiting: r.enabled === 1 ? t.pending.length : 0,
    failures: r.failures,
  };
  return view;
}

/** GET: a pipeline's triggers, as the owner's page shows them */
export function triggersFor(
  projectId: unknown,
  file: unknown,
  now = Date.now()
): TriggersResponse {
  const { project, read } = pipelineOf(projectId, file);
  const approved = isApprovedRead(project.id, read.slug, read);
  const perHour = store.perHourOf(project.id, read.slug);
  return {
    triggers: store
      .triggersOf(project.id, read.slug)
      .map((t) => viewOf(t, approved)),
    perHour,
    perHourDefault: PER_HOUR_DEFAULT,
    firedLastHour: store.firedSince(project.id, read.slug, now - 3600_000),
    approved,
    timeZone: serverTimeZone(),
    defaultBranch: knownDefaultBranch(project.id),
  };
}

const firstSlot = (spec: TriggerSpec, now: number) =>
  spec.kind === "schedule" ? nextSlot(spec, now) : null;

function specOf(raw: unknown): TriggerSpec {
  const got = cleanTriggerSpec(raw, serverTimeZone());
  if (!got.ok) throw new PipelineRefused(got.error, 400, { field: "trigger" });
  return got.spec;
}

/** POST: a new trigger, on unless `on` is false */
export function addTrigger(
  projectId: unknown,
  file: unknown,
  body: { trigger?: unknown; on?: unknown },
  now = Date.now()
): TriggerView {
  const { project, read } = pipelineOf(projectId, file);
  const spec = specOf(body.trigger);
  if (body.on !== undefined && typeof body.on !== "boolean")
    throw new PipelineRefused(W.bad, 400);
  if (store.triggersOf(project.id, read.slug).length >= TRIGGERS_MAX)
    throw new PipelineRefused(W.tooMany, 409);
  const on = body.on !== false;
  const t = store.insertTrigger({
    projectId: project.id,
    file: read.slug,
    spec,
    enabled: on,
    nextAt: on ? firstSlot(spec, now) : null,
    now,
  });
  store.setLine(t.row.id, on ? "Turned on" : "Added, off", now);
  ensureLoop();
  return viewOf(
    store.triggerById(t.row.id)!,
    isApprovedRead(project.id, read.slug, read)
  );
}

function ownTrigger(
  projectId: string,
  file: string,
  id: unknown
): store.Trigger {
  const t =
    typeof id === "string" && TRIGGER_ID.test(id)
      ? store.triggerById(id)
      : null;
  if (!t || t.row.project_id !== projectId || t.row.file !== file)
    throw new PipelineRefused(W.gone, 404);
  return t;
}

/**
 * PATCH { id, on?, trigger? }: turned on (a fresh start: failures, a
 * pause and what it saw are cleared), turned off, or changed. A change
 * of one that is on starts it afresh too
 */
export function changeTrigger(
  projectId: unknown,
  file: unknown,
  body: { id?: unknown; on?: unknown; trigger?: unknown },
  now = Date.now()
): TriggerView {
  const { project, read } = pipelineOf(projectId, file);
  const t = ownTrigger(project.id, read.slug, body.id);
  if (body.on !== undefined && typeof body.on !== "boolean")
    throw new PipelineRefused(W.bad, 400);
  if (body.on === undefined && body.trigger === undefined)
    throw new PipelineRefused(W.bad, 400);
  const spec = body.trigger !== undefined ? specOf(body.trigger) : t.spec;
  if (!spec) throw new PipelineRefused(W.bad, 400);
  const on = body.on ?? t.row.enabled === 1;
  if (on) {
    store.armTrigger(t.row.id, spec, firstSlot(spec, now), now);
    store.setLine(
      t.row.id,
      body.trigger !== undefined ? "Changed and on" : "Turned on",
      now
    );
  } else {
    store.disarmTrigger(t.row.id, spec, now);
    store.setLine(t.row.id, "Turned off", now);
  }
  ensureLoop();
  return viewOf(
    store.triggerById(t.row.id)!,
    isApprovedRead(project.id, read.slug, read)
  );
}

/** DELETE: the trigger goes, and the commit it fetched into the project */
export async function removeTrigger(
  projectId: unknown,
  file: unknown,
  id: unknown,
  drop: (dir: string, id: string) => Promise<void> = async () => {}
): Promise<void> {
  const { project, read } = pipelineOf(projectId, file);
  const t = ownTrigger(project.id, read.slug, id);
  store.deleteTrigger(t.row.id);
  const dir = folderOf(project);
  if (dir) await drop(dir, t.row.id).catch(() => {});
}

/** PATCH { perHour }: the pipeline's triggered runs an hour */
export function setPerHour(
  projectId: unknown,
  file: unknown,
  raw: unknown
): number {
  const { project, read } = pipelineOf(projectId, file);
  const n = cleanPerHour(raw);
  if (n === null) throw new PipelineRefused(W.perHour, 400);
  store.setPerHour(project.id, read.slug, n);
  return n;
}

/** For the phone approval's words: what the trigger is, by its id */
export function triggerWords(id: string): { text: string; on: boolean } | null {
  const t = TRIGGER_ID.test(id) ? store.triggerById(id) : null;
  if (!t?.spec) return null;
  return {
    text: triggerText(t.spec, knownDefaultBranch(t.row.project_id)),
    on: t.row.enabled === 1,
  };
}

// ---- the pass ----

export type MachineFact =
  | { ok: true }
  | { ok: false; wait: boolean; why: string };

export interface TriggerDeps {
  now(): number;
  pollMs(): number;
  remoteHeads(dir: string): Promise<Heads | string>;
  openPulls(dir: string): Promise<OpenPull[] | string>;
  /** Fetches the ref into the project's repository; the commit it is now */
  fetchRef(dir: string, ref: string, triggerId: string): Promise<string>;
  /** The project folder's own last commit */
  localHead(dir: string): Promise<string>;
  /** Whether a run can start on the machine the pipeline names */
  machine(machine: string | undefined): MachineFact;
  start(t: {
    project: string;
    file: string;
    source: TriggerSource;
    commit: string | null;
  }): RunView;
  tell(notice: { title: string; body: string }): void;
  /** Settings, Notifications, Runs: "When a run fails" */
  tellFailures(): boolean;
}

export interface PassReport {
  started: number;
  failed: number;
  skipped: number;
  waiting: number;
  paused: number;
}

/** The machine a pipeline runs on: wait while it is offline, else fail */
export function liveMachine(machine: string | undefined): MachineFact {
  const target = findCommandTarget(machine ?? HERE);
  if (!target)
    return { ok: false, wait: false, why: R.no_machine(machine ?? HERE) };
  if (target.machine) {
    let online = false;
    try {
      online = linkHub().presence(target.id) === "online";
    } catch {
      online = false;
    }
    if (!online)
      return { ok: false, wait: true, why: `${target.name} is offline` };
  }
  const why = whyNotCommand(target, true);
  return why ? { ok: false, wait: false, why } : { ok: true };
}

const failedLine = (why: string) => `Failed: ${why}`;

function pauseNotice(name: string, why: string) {
  return {
    title: `Trigger paused: ${name}`,
    body: `${why}. Turn it on again when it's fixed.`,
  };
}

/** A failure (a run that failed, or one that couldn't start), counted */
function countFailure(
  t: store.Trigger,
  name: string,
  why: string,
  deps: TriggerDeps,
  report: PassReport
): void {
  const fresh = store.triggerById(t.row.id) ?? t;
  const after = afterRun(
    {
      failures: fresh.row.failures,
      enabled: fresh.row.enabled === 1,
      pausedWhy: fresh.row.paused_why,
    },
    false,
    why
  );
  const now = deps.now();
  store.setFailures(
    fresh.row.id,
    after.failures,
    after.paused ? after.pausedWhy : null,
    now
  );
  if (after.paused) {
    report.paused++;
    store.setLine(fresh.row.id, after.pausedWhy ?? "Paused", now);
    deps.tell(pauseNotice(name, after.pausedWhy ?? "Paused"));
  }
}

/** Triggered runs that ended since the last pass: a failure counts, a pass clears */
function countEnds(deps: TriggerDeps, report: PassReport): void {
  for (const run of store.uncounted()) {
    if (!store.markCounted(run.id)) continue;
    const t = run.trigger_id ? store.triggerById(run.trigger_id) : null;
    if (!t) continue;
    const now = deps.now();
    if (run.state === "passed") {
      store.setFailures(t.row.id, 0, null, now);
      continue;
    }
    if (run.state !== "failed") continue;
    const source = readSource(run.source);
    if (deps.tellFailures())
      deps.tell({
        title: `Pipeline failed: ${run.name} #${run.number}`,
        body: `Started by ${source?.text ?? "a trigger"}`,
      });
    countFailure(t, run.name, `run #${run.number} failed`, deps, report);
  }
}

const refOf = (e: PendingEvent): string | null =>
  e.pr !== undefined
    ? `refs/pull/${e.pr}/head`
    : e.branch !== undefined
      ? `refs/heads/${e.branch}`
      : null;

/** The heads a trigger watches, from what the remote said */
function watched(
  spec: TriggerSpec,
  heads: Heads | null,
  pulls: OpenPull[] | null
): Observed[] | null {
  if (spec.kind === "push") {
    if (!heads) return null;
    const pattern = spec.branch ?? heads.defaultBranch;
    if (!pattern) return [];
    return [...heads.heads]
      .filter(([b]) => branchMatches(pattern, b))
      .map(([b, sha]) => ({ key: branchKey(b), sha, branch: b }));
  }
  if (spec.kind === "pull_request") {
    if (!pulls) return null;
    return (
      pulls
        // A fork's pull request is someone else's code: never run here
        .filter((p) => !p.fork && (!spec.base || p.base === spec.base))
        .map((p) => ({ key: pullKey(p.number), sha: p.sha, pr: p.number }))
    );
  }
  return null;
}

/** Each push and pull request trigger looks at its project's remote */
async function look(
  triggers: readonly store.Trigger[],
  deps: TriggerDeps,
  approvedOf: (t: store.Trigger) => boolean
): Promise<void> {
  const byProject = new Map<string, store.Trigger[]>();
  for (const t of triggers) {
    if (!t.spec || t.spec.kind === "schedule") continue;
    const list = byProject.get(t.row.project_id) ?? [];
    list.push(t);
    byProject.set(t.row.project_id, list);
  }
  for (const [projectId, list] of byProject) {
    const project = getProject(projectId);
    const dir = project && !project.is_uncategorized ? folderOf(project) : null;
    const now = deps.now();
    const every = deps.pollMs();
    let heads: Heads | string | null = null;
    let pulls: OpenPull[] | string | null = null;
    if (!dir) heads = pulls = "This project's folder is gone";
    else {
      if (list.some((t) => t.spec?.kind === "push"))
        heads = await cached(looks().heads, projectId, now, every, () =>
          deps.remoteHeads(dir)
        );
      if (list.some((t) => t.spec?.kind === "pull_request"))
        pulls = await cached(looks().pulls, projectId, now, every, () =>
          deps.openPulls(dir)
        );
    }
    for (const t of list) {
      const got = t.spec!.kind === "push" ? heads : pulls;
      if (typeof got === "string") {
        store.setPollError(t.row.id, got);
        continue;
      }
      const current = watched(
        t.spec!,
        typeof heads === "string" ? null : heads,
        typeof pulls === "string" ? null : pulls
      );
      if (!current) continue;
      const fresh = store.triggerById(t.row.id);
      if (!fresh || !fresh.row.enabled || fresh.row.busy_at !== null) continue;
      const seen = observe(fresh.seen, fresh.row.primed === 1, current, now);
      // A version the owner hasn't approved: what it saw is remembered,
      // nothing waits to run
      const events = approvedOf(fresh) ? seen.events : [];
      store.setSeen(
        fresh.row.id,
        seen.seen,
        mergePending(fresh.pending, events),
        null,
        now
      );
    }
  }
}

/** One pass: count ended runs, look at the remotes, start what is due */
export async function triggersPass(deps: TriggerDeps): Promise<PassReport> {
  const report: PassReport = {
    started: 0,
    failed: 0,
    skipped: 0,
    waiting: 0,
    paused: 0,
  };
  if (!triggersOn()) return report;
  store.settleBusy(deps.now() - 10 * 60_000);
  countEnds(deps, report);
  // The file as it is now, read once per pipeline per pass
  const reads = new Map<
    string,
    {
      project: Project | null;
      text: string | null;
      hash: string;
      approved: boolean;
    }
  >();
  const readOf = (t: store.Trigger) => {
    const key = `${t.row.project_id}\n${t.row.file}`;
    let r = reads.get(key);
    if (!r) {
      const project = getProject(t.row.project_id);
      const got =
        project && !project.is_uncategorized
          ? readOne(folderOf(project), t.row.file).file
          : null;
      r = {
        project,
        text: got?.error ? null : (got?.text ?? null),
        hash: got?.hash ?? "",
        approved: isApprovedRead(t.row.project_id, t.row.file, got),
      };
      reads.set(key, r);
    }
    return r;
  };
  await look(store.enabledTriggers(), deps, (t) => readOf(t).approved);
  for (const t of store.enabledTriggers()) {
    try {
      await one(t, readOf(t), deps, report);
    } catch (error) {
      console.error("[triggers]", t.row.id, error);
    }
  }
  return report;
}

async function one(
  t: store.Trigger,
  file: { project: Project | null; text: string | null; approved: boolean },
  deps: TriggerDeps,
  report: PassReport
): Promise<void> {
  const spec = t.spec;
  if (!spec) return;
  const now = deps.now();
  const r = t.row;
  const event = t.pending[0] ?? null;
  const due =
    spec.kind === "schedule" ? r.next_at !== null && now >= r.next_at : !!event;
  if (!due) {
    if (r.wait_why) store.setWaiting(r.id, null, now);
    return;
  }
  const parsed = file.text !== null ? parsePipeline(file.text) : null;
  const name = parsed?.ok ? parsed.def.name : r.file;

  // Changed since the owner approved it: nothing runs, the slot or the
  // commit is skipped at once, said plainly
  if (!file.approved) {
    const line = "Skipped: the pipeline changed since you approved it";
    if (spec.kind === "schedule")
      store.moveSlot(r.id, r.next_at, nextSlot(spec, now), line, now);
    else store.dropPending(r.id, event!.key, event!.sha, line, now);
    report.skipped++;
    return;
  }

  // Why it can't start now: a wait (offline, the cap, the last run going)
  // or a failure (no such machine, its switch off, an unreadable file)
  const machine = parsed?.ok ? deps.machine(parsed.def.machine) : null;
  const hard = !file.project
    ? "its project isn't on this server any more"
    : !parsed?.ok
      ? parsed && !parsed.ok
        ? parsed.error
        : R.unreadable
      : machine && !machine.ok && !machine.wait
        ? machine.why
        : null;
  const perHour = store.perHourOf(r.project_id, r.file);
  const soft =
    machine && !machine.ok && machine.wait
      ? machine.why
      : capLeft(
            store.firedSince(r.project_id, r.file, now - 3600_000),
            perHour
          ) <= 0
        ? capLine(perHour)
        : store.liveTriggered(r.project_id, r.file)
          ? "The last triggered run is still going"
          : null;
  const block = hard ? null : soft;

  let late = false;
  let claimed: boolean;
  if (spec.kind === "schedule") {
    const step = decideDue(
      {
        enabled: true,
        nextRunAt: r.next_at,
        schedule: spec.when,
        waitWhy: r.wait_why,
      },
      now,
      { starting: r.busy_at !== null, block },
      spec.timezone
    );
    if (step.do === "nothing") return;
    if (step.do === "wait") {
      store.setWaiting(r.id, step.why, now);
      report.waiting++;
      return;
    }
    if (step.do === "skip") {
      if (store.moveSlot(r.id, r.next_at, step.next, step.line, now)) {
        report.skipped++;
        deps.tell({ title: `Trigger skipped: ${name}`, body: step.line });
      }
      return;
    }
    late = step.late;
    claimed = store.claim(r.id, now, {
      slot: { was: r.next_at!, next: step.next },
    });
  } else {
    const step = decideEvent(event!, now, block, r.wait_why);
    if (step.do === "wait") {
      store.setWaiting(r.id, step.why, now);
      report.waiting++;
      return;
    }
    if (step.do === "skip") {
      if (store.dropPending(r.id, event!.key, event!.sha, step.line, now)) {
        report.skipped++;
        deps.tell({ title: `Trigger skipped: ${name}`, body: step.line });
      }
      return;
    }
    claimed = store.claim(r.id, now, {
      event: { key: event!.key, sha: event!.sha },
    });
  }
  if (!claimed) return;

  // Claimed: it starts now, or fails and is counted
  let line: string;
  let runId: string | null = null;
  let ok = false;
  let ran: { key: string; sha: string } | null = null;
  try {
    if (hard) throw new Error(hard);
    let commit: string | null = null;
    let source: TriggerSource;
    if (spec.kind === "schedule") {
      // The project's last commit, checked out fresh: never the unsaved
      // files a chat may have left in the project's folder
      const dir = file.project ? folderOf(file.project) : null;
      if (!dir) throw new Error("its project's folder is gone");
      commit = await deps.localHead(dir);
      source = {
        kind: "schedule",
        text: "schedule",
        triggerId: r.id,
        sha: commit,
        due: r.next_at ?? undefined,
      };
    } else {
      const e = event!;
      const ref = refOf(e);
      const dir = file.project ? folderOf(file.project) : null;
      if (!ref || !dir) throw new Error("its commit couldn't be found");
      commit = await deps.fetchRef(dir, ref, r.id);
      // Moved on since it was seen: the newest commit runs, and counts as seen
      if (commit !== e.sha) ran = { key: e.key, sha: commit };
      source = {
        kind: spec.kind,
        text: "",
        triggerId: r.id,
        sha: commit,
        ...(e.branch !== undefined ? { branch: e.branch } : {}),
        ...(e.pr !== undefined ? { pr: e.pr } : {}),
      };
      source.text = sourceText(source);
    }
    const view = deps.start({
      project: r.project_id,
      file: r.file,
      source,
      commit,
    });
    ok = true;
    runId = view.sourceId;
    const number = view.pipeline?.number;
    line = `Started run${number ? ` #${number}` : ""}: ${source.text}`;
    if (late && r.next_at !== null && spec.kind === "schedule")
      line += `. ${lateLine(r.next_at, deps.now(), spec.timezone)}`;
    report.started++;
  } catch (error) {
    const why =
      (error instanceof Error && error.message.slice(0, 200)) ||
      "it couldn't start";
    line = failedLine(
      why === "not_found" ? "Pipelines or its triggers are off" : why
    );
    report.failed++;
  }
  store.release(r.id, { ok, line, runId, now: deps.now(), seen: ran });
  if (!ok) {
    if (deps.tellFailures())
      deps.tell({ title: `Trigger failed: ${name}`, body: line });
    countFailure(t, name, line.replace(/^Failed: /, ""), deps, report);
  }
}

// ---- the real world ----

export function liveTriggerDeps(ctx: () => ViewContext): TriggerDeps {
  // Loaded here, not at the top: the routes never need git or gh
  const git = () =>
    import("./triggers-git") as Promise<typeof import("./triggers-git")>;
  return {
    now: Date.now,
    pollMs,
    remoteHeads: async (dir) => (await git()).remoteHeads(dir),
    openPulls: async (dir) => (await git()).openPulls(dir),
    fetchRef: async (dir, ref, id) => (await git()).fetchRef(dir, ref, id),
    localHead: async (dir) => (await git()).localHead(dir),
    machine: liveMachine,
    start: (t) => startTriggered(t, ctx()),
    tell: (notice) => tellOwner(notice, null),
    tellFailures: () => readRunNotify().failed,
  };
}

// The loop is started from lib/tickers.ts (server.ts's copy of this
// module); the routes' copy wakes it through globalThis
const hook = globalThis as typeof globalThis & {
  __agentosTriggersWake?: () => void;
};
export const onTriggerChange = (fn: () => void) => {
  hook.__agentosTriggersWake = fn;
};
function ensureLoop(): void {
  try {
    hook.__agentosTriggersWake?.();
  } catch (error) {
    console.error("[triggers] wake:", error);
  }
}

/** The runs a pull request's commit had from triggers (the Pull requests page) */
export function triggeredRunsFor(sha: string): PipelineRunRow[] {
  return /^[0-9a-f]{40}$/.test(sha) ? store.triggeredRunsOf(sha) : [];
}
