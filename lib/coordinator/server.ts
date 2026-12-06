/**
 * Labs' Coordinator chats' real world (lib/coordinator/runner.ts takes it
 * as deps): the coordinator chat, the linked machines' switches, a worker
 * chat's live state, the owner's notices, and a worker's start.
 *
 * A worker starts as a chat's start_session would: POST /api/sessions on
 * this server over loopback, or /m/<id>/api/sessions down the link to a
 * linked machine, marked as an agent's request (x-agentos-origin: agent)
 * from the coordinator chat (x-agentos-actor). So the server's own rules
 * apply: never Full access, never auto-approve, and a linked machine only
 * when the owner lets chats here start sessions there.
 *
 * A worker here is read from its terminal and transcript; one on a linked
 * machine through the same two reads read_session uses (its last turn and
 * the prompt on its screen). A worker here whose task runs beside others
 * starts in its own git worktree (lib/coordinator/worktrees.ts). Server
 * only.
 */

import { readScreenPrompt } from "@/lib/agent-origin";
import { getFlag } from "@/lib/flags";
import type { PermissionPrompt } from "@/lib/permission-prompt";
import type { AskAnswer, AskQuestionSpec } from "@/lib/ask-screen";
import { getDb, queries, type Session } from "@/lib/db";
import { machineById } from "@/lib/link/store";
import { HUB_TARGET, MACHINE_HEADER } from "@/lib/machine-marker";
import { getProject } from "@/lib/projects";
import type { ReplyContext } from "@/lib/reply-context";
import { isRunning, tmuxNameOf } from "@/lib/session-launch";
import { readiness } from "@/lib/session-ready";
import { sessionReplyContext } from "@/lib/session-reply-context";
import { machineCheck, tellOwner } from "@/lib/automations/server";
import type { CoordinatorDeps } from "./runner";
import {
  clip,
  endsAsking,
  groupDelivered,
  worktreeNote,
  type WorkerLook,
} from "./rules";
import { coordStore } from "./store";
import { setupWorktree } from "@/lib/env-setup";
import { runInBackground } from "@/lib/async-operations";
import { worktreeFor } from "./worktrees";
import { LINE_MAX, type Delivered, type Plan, type PlanTask } from "./types";

const START_TIMEOUT_MS = 60_000;
const READ_TIMEOUT_MS = 10_000;

const port = () => Number(process.env.PORT || "3011");

const sessionOf = (id: string): Session | null =>
  (queries.getSession(getDb()).get(id) as Session | undefined) ?? null;

/** "wants to run …": what a permission prompt or a question asks */
function askLine(
  prompt: { title?: string; detail?: string; question?: string } | null,
  context: ReplyContext | null
): string | null {
  if (prompt) {
    const what = (prompt.detail || prompt.title || "").split("\n")[0].trim();
    if (what) return `Wants permission: ${what}`;
    if (prompt.question) return prompt.question;
  }
  if (context?.question) return `Asks: ${context.question}`;
  return null;
}

/** The look a worker's last turn gives, once its chat can be read */
function fromContext(context: ReplyContext | null): WorkerLook {
  if (!context) return { kind: "starting" };
  if (context.kind === "message") {
    const at = context.ts ? Date.parse(context.ts) : NaN;
    return {
      kind: "idle",
      replied: true,
      repliedAt: Number.isFinite(at) ? at : null,
      summary: context.excerpt || null,
      asks: endsAsking(context.text),
    };
  }
  if (context.kind === "ask" || context.kind === "permission")
    return { kind: "needs_you", line: askLine(null, context) };
  return { kind: "working", line: context.excerpt || null };
}

/** A worker on this server: its terminal, screen and transcript */
async function lookHere(sessionId: string): Promise<WorkerLook> {
  const session = sessionOf(sessionId);
  if (!session || session.moved_to) return { kind: "gone" };
  if (session.settled_at || session.paused_at) return { kind: "stopped" };
  if (!(await isRunning(session))) return { kind: "stopped" };
  const ready = await readiness(session);
  const context = await sessionReplyContext(session).catch(() => null);
  if (ready.ready) {
    const look = fromContext(context);
    // Idle with nothing said yet: its task hasn't gone in
    return look.kind === "idle"
      ? look
      : { kind: "idle", replied: false, repliedAt: null, summary: null };
  }
  if (ready.holdReason === "permission" || ready.holdReason === "asking") {
    const prompt = await readScreenPrompt(tmuxNameOf(session)).catch(
      () => null
    );
    return { kind: "needs_you", line: askLine(prompt, context) };
  }
  if (ready.holdReason === "limited")
    return {
      kind: "working",
      line: "Hit a usage limit, waiting for it to reset",
    };
  return {
    kind: "working",
    line: context?.kind === "working" ? context.excerpt || null : null,
  };
}

/** A read down the link: its status and JSON, or null when it failed */
async function machineRead(
  path: string
): Promise<{ status: number; body: unknown } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
  try {
    const res = await fetch(`http://127.0.0.1:${port()}${path}`, {
      headers: { "X-AgentOS-Origin": "agent" },
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => null)) as unknown;
    return { status: res.status, body };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function machineGet(path: string): Promise<unknown | null> {
  const read = await machineRead(path);
  return read && read.status >= 200 && read.status < 300 ? read.body : null;
}

/** The machine's own answer for a chat it doesn't have */
const noSuchChat = (read: { status: number; body: unknown } | null) =>
  read?.status === 404 &&
  (read.body as { error?: unknown } | null)?.error === "Session not found";

/** A worker on a linked machine: read_session's reads, down the link */
async function lookThere(
  machine: string,
  sessionId: string
): Promise<WorkerLook> {
  if (!/^m_[0-9a-f]{12}$/.test(machine) || !/^[\w-]{1,64}$/.test(sessionId))
    return { kind: "unknown" };
  if (!machineCheck(machine).ok) return { kind: "unknown" };
  const base = `/m/${machine}/api/sessions/${sessionId}`;
  const [cr, pr] = await Promise.all([
    machineRead(`${base}/reply-context`),
    machineRead(`${base}/prompt`),
  ]);
  // Deleted there: both reads say the machine has no such chat
  if (noSuchChat(cr) && noSuchChat(pr)) return { kind: "gone" };
  const ok = (r: typeof cr) =>
    r && r.status >= 200 && r.status < 300 ? r.body : null;
  const c = ok(cr);
  const p = ok(pr);
  // Online (machineCheck) yet unreadable: stopped once it lasts
  if (c === null) return { kind: "unreadable" };
  const context = (c as { context?: ReplyContext | null }).context ?? null;
  const prompt =
    (p as { prompt?: { title?: string; detail?: string; question?: string } })
      ?.prompt ?? null;
  // A prompt on screen before or during a turn is the owner's to answer
  if (prompt && (!context || context.kind === "working"))
    return { kind: "needs_you", line: askLine(prompt, context) };
  return fromContext(context);
}

/** The project a worker starts in on a linked machine: the same name */
async function projectThere(
  machine: string,
  name: string | null
): Promise<string> {
  if (!name) throw new Error("the plan has no project to start in there");
  const data = (await machineGet(`/m/${machine}/api/projects`)) as {
    projects?: { id: string; name: string }[];
  } | null;
  const list = Array.isArray(data)
    ? (data as { id: string; name: string }[])
    : (data?.projects ?? []);
  const hit = list.find(
    (p) => p.name.trim().toLowerCase() === name.trim().toLowerCase()
  );
  if (!hit) throw new Error(`there's no project named ${name} there`);
  return hit.id;
}

/** POST /api/sessions as the coordinator chat, here or on a machine */
async function startWorker(
  plan: Plan,
  task: PlanTask,
  prompt: string,
  lead: { name: string; tmux: string }
): Promise<{ sessionId: string; name: string | null }> {
  const name = task.title.slice(0, 60);
  const project = plan.projectId ? getProject(plan.projectId) : undefined;
  let path: string;
  let body: Record<string, unknown>;
  if (!task.machine) {
    const coordinator = sessionOf(plan.sessionId);
    const known = project && !project.is_uncategorized ? project : null;
    const folder =
      known?.working_directory ?? coordinator?.working_directory ?? "~";
    // Beside other workers: its own worktree and branch, made first
    const own = await worktreeFor(coordStore(getDb()), plan, task, folder);
    // As a new session in a worktree: env files copied and the project's
    // setup run (once its .agent-os.json is approved), in the background
    if (own?.fresh) {
      const made = own.path;
      runInBackground(async () => {
        await setupWorktree({
          worktreePath: made,
          sourcePath: folder.replace(/^~(?=$|\/)/, process.env.HOME || ""),
          projectId: known?.id,
        });
      }, `setup-coordinator-worktree-${task.id}`);
    }
    path = "/api/sessions";
    // As start_session sends it: Claude, never auto-approve, started now
    body = {
      name,
      projectId: known?.id ?? "uncategorized",
      workingDirectory: own?.path ?? folder,
      agentType: "claude",
      autoApprove: false,
      useWorktree: false,
      initialPrompt: own ? `${prompt}\n\n${worktreeNote(own.branch)}` : prompt,
      launch: true,
    };
  } else {
    if (!/^m_[0-9a-f]{12}$/.test(task.machine))
      throw new Error("no such machine");
    const check = machineCheck(task.machine);
    if (!check.ok) throw new Error(check.why);
    // The machine makes it a Claude chat that asks first, in its project
    path = `/m/${task.machine}/api/sessions`;
    body = {
      name,
      projectId: await projectThere(task.machine, project?.name ?? null),
      initialPrompt: prompt,
      useWorktree: false,
      launch: true,
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), START_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port()}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Not the owner's browser: the coordinator chat's own request
        "X-AgentOS-Origin": "agent",
        ...(/^[\w.:-]{1,128}$/.test(lead.tmux)
          ? { "X-AgentOS-Actor": lead.tmux }
          : {}),
        ...(task.machine ? {} : { [MACHINE_HEADER]: HUB_TARGET }),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    throw new Error(
      task.machine
        ? "the machine couldn't be reached"
        : "AgentOS couldn't be reached"
    );
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => ({}))) as {
    session?: { id?: unknown; name?: unknown };
    error?: unknown;
  };
  const id = data.session?.id;
  const said = typeof data.error === "string" ? data.error.slice(0, 160) : "";
  if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id) || !res.ok)
    throw new Error(said || `the chat couldn't be started (${res.status})`);
  return {
    sessionId: id,
    name: typeof data.session?.name === "string" ? data.session.name : name,
  };
}

export function liveCoordinatorDeps(): CoordinatorDeps {
  return {
    store: coordStore(getDb()),
    now: Date.now,
    coordinator: (sessionId) => {
      const s = sessionOf(sessionId);
      if (!s || s.moved_to) return null;
      return { name: s.name, tmux: tmuxNameOf(s) };
    },
    machine: machineCheck,
    look: (task) =>
      task.machine
        ? lookThere(task.machine, task.worker!.sessionId)
        : lookHere(task.worker!.sessionId),
    start: startWorker,
    tell: (notice, sessionId) => tellOwner(notice, sessionId),
  };
}

/** The coordinator chat for a new plan: on this server, and its project */
export function coordinatorChat(
  sessionId: string
): { session: Session; projectId: string | null } | null {
  const s = sessionOf(sessionId);
  if (!s || s.moved_to) return null;
  return {
    session: s,
    projectId:
      s.project_id && s.project_id !== "uncategorized" ? s.project_id : null,
  };
}

/**
 * Whether tasks may name these machines: linked, approved, and letting
 * chats here start sessions there (online or not: an offline one waits)
 */
export function machinesAllowed(machines: (string | null)[]): boolean {
  return machines.every((m) => {
    if (!m) return true;
    const row = machineById(m);
    return !!row && row.status === "approved" && row.agents === 1;
  });
}

/**
 * What the plan's workers delivered: the items they sent with the deliver
 * tool (with their versions), then the pages its workers on this server
 * published (Mocks), newest first
 */
export function deliveredBy(plan: Plan): Delivered[] {
  const items = groupDelivered(coordStore(getDb()).delivered(plan.id));
  return [...items, ...mocksBy(plan)].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The pages the plan's workers on this server published (Mocks) */
function mocksBy(plan: Plan): Delivered[] {
  const workers = new Map<string, string>();
  for (const t of plan.tasks)
    if (t.worker && !t.machine) workers.set(t.worker.sessionId, t.id);
  if (!workers.size) return [];
  const ids = [...workers.keys()];
  const rows = getDb()
    .prepare(
      `SELECT url, session_id, title, file, versions, updated_at FROM mocks
       WHERE session_id IN (${ids.map(() => "?").join(", ")})
         AND archived_at IS NULL
       ORDER BY updated_at DESC LIMIT 50`
    )
    .all(...ids) as {
    url: string;
    session_id: string;
    title: string | null;
    file: string | null;
    versions: number;
    updated_at: number;
  }[];
  return rows.map((r) => ({
    key: `mock:${r.url}`,
    from: "mock" as const,
    kind: "page" as const,
    url: r.url,
    note: null,
    file: null,
    title:
      r.title ||
      (r.file
        ? r.file
            .split("/")
            .pop()!
            .replace(/\.(html?|md)$/i, "")
        : "") ||
      "A page",
    versions: r.versions,
    sessionId: r.session_id,
    taskId: workers.get(r.session_id)!,
    updatedAt: r.updated_at,
    itemId: null,
    earlier: [],
  }));
}

/**
 * The task a worker chat on this server delivers for: the newest started
 * one it is the worker of, in a plan that still exists
 */
export function workerTask(sessionId: string): PlanTask | null {
  const store = coordStore(getDb());
  const mine = store
    .tasksOfWorkers([sessionId])
    .filter((t) => !t.machine && t.state !== "queued")
    .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  return mine[0] ?? null;
}

/** Whether a task's worker chat on this server is still running */
export async function workerRunning(task: PlanTask | undefined) {
  if (!task?.worker || task.machine) return false;
  const s = sessionOf(task.worker.sessionId);
  return !!s && !s.moved_to && (await isRunning(s).catch(() => false));
}

/**
 * The folder a worker chat on this server was started in: where it may
 * deliver files from
 */
export function workerFolder(sessionId: string): string | null {
  const s = sessionOf(sessionId);
  return s && !s.moved_to ? s.working_directory : null;
}

/** "Bash command: npm test" or the question: what a prompt asks, one line */
export function questionLine(prompt: PermissionPrompt): string {
  const first = (t: string | undefined) => (t ?? "").split("\n")[0].trim();
  const text =
    first(prompt.question) && !/^do you want to/i.test(first(prompt.question))
      ? first(prompt.question)
      : [first(prompt.title), first(prompt.detail) || first(prompt.description)]
          .filter(Boolean)
          .join(": ");
  return clip(text || "A question", LINE_MAX);
}

/**
 * The owner answered a worker from the Work panel (POST /api/sessions/
 * [id]/prompt with via: "work"): its task, what was asked in one line, the
 * option chosen and when go in the plan's Answered. Nothing else of the
 * prompt is kept. Quietly nothing when the flag is off or the chat isn't
 * a plan's worker here
 */
export function recordWorkAnswer(
  sessionId: string,
  prompt: PermissionPrompt,
  choice: string,
  now = Date.now()
): boolean {
  return recordWorkLines(
    sessionId,
    [{ question: questionLine(prompt), choice }],
    now
  );
}

/** Answers' lines in the plan's Answered, when the chat is a worker here */
export function recordWorkLines(
  sessionId: string,
  lines: readonly { question: string; choice: string }[],
  now = Date.now()
): boolean {
  if (!getFlag("coordinator") || lines.length === 0) return false;
  const task = workerTask(sessionId);
  if (!task) return false;
  const store = coordStore(getDb());
  for (const l of lines)
    store.addAnswer(
      {
        planId: task.planId,
        taskId: task.id,
        question: clip(l.question, LINE_MAX) || "A question",
        choice: clip(l.choice, 120) || "Answered",
      },
      now
    );
  return true;
}

/**
 * The lines an answer to Claude's question screen (POST /ask) records:
 * each question, and the labels picked, read from the worker's own
 * transcript; your own words are only "Your own answer", never their text.
 * Null when the chat isn't a plan's worker here
 */
export async function workAskLines(
  session: Session,
  questions: readonly AskQuestionSpec[],
  answers: readonly AskAnswer[]
): Promise<{ question: string; choice: string }[] | null> {
  if (!getFlag("coordinator") || !workerTask(session.id)) return null;
  const context = await sessionReplyContext(session).catch(() => null);
  const asked = context?.kind === "ask" ? (context.questions ?? []) : [];
  return questions.map((q, i) => {
    const known = asked.find((a) => a.question === q.question) ?? asked[i];
    const a = answers[i];
    const labels = (a?.picks ?? []).map(
      (n) => known?.options[n]?.label ?? `Option ${n + 1}`
    );
    if (a?.other?.trim()) labels.push("Your own answer");
    return {
      question: known?.question || q.question || "A question",
      choice: labels.join(", ") || "Answered",
    };
  });
}
