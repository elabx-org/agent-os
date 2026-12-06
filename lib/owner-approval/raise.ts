/**
 * Phone approval for the owner-only routes that can only tell whether a
 * request raises something by reading the server first: what a session
 * runs with now, a project's defaults, a machine's share. Each is a route's
 * `action` for ownerApproved (gate.ts), so it runs only for the owner's
 * page with ask-first on. A live mode it can't read counts as the lowest,
 * so a raise asks; a session that isn't there, isn't running or can't be
 * restarted is left to the route, which answers those.
 *
 * The words are actions.ts's. Server only.
 */

import { getDb, queries, type Session } from "../db";
import { backupRow } from "../backup/store";
import { cleanShare, shareOf } from "../backup/share";
import { parseJobRule } from "../jobs/types";
import { parseProjectHooks } from "../project-hooks";
import { machineById } from "../link/store";
import { isPaused } from "../handoff-types";
import { resolveProjectDefaults } from "../project-config";
import { getProject } from "../projects";
import { isSettled } from "../settle-types";
import {
  effectiveMode,
  isEscalation,
  normalizeMode,
  parseLaunchCaps,
  type Mode,
} from "../permission-mode";
import { readLiveMode } from "../permission-mode-live";
import { isRunning } from "../session-launch";
import {
  copyFullAccessAction,
  cycleAction,
  hooksAction,
  jobRuleAction,
  newFullAccessAction,
  raiseAction,
  shareAction,
  takeSettingsAction,
  type TierAAction,
} from "./actions";
import { actionContext } from "./context";

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);

const own = (o: unknown, key: string): unknown =>
  isObj(o) && Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined;

/** The path segment after `after` ("sessions" → its id), decoded */
function segmentAfter(request: Request, after: string): string | null {
  try {
    const parts = new URL(request.url).pathname.split("/");
    const at = parts.indexOf(after);
    const raw = at >= 0 ? parts[at + 1] : undefined;
    return raw ? decodeURIComponent(raw) : null;
  } catch {
    return null;
  }
}

function sessionOf(request: Request): Session | null {
  const id = segmentAfter(request, "sessions");
  if (!id) return null;
  return (queries.getSession(getDb()).get(id) as Session | undefined) ?? null;
}

const FULL: Mode = "bypassPermissions";

// ---------------------------------------------------------------------------
// Starting a session with full access

/**
 * POST /api/sessions: full access asked for, or a project's default of
 * full access for a request that names no mode (as the route decides it)
 */
export async function newSessionAsk(
  _request: Request,
  body: unknown
): Promise<TierAAction | null> {
  if (!isObj(body)) return null;
  const requested = own(body, "permissionMode");
  const autoApprove = own(body, "autoApprove");
  const projectId = own(body, "projectId");
  let agent = own(body, "agentType");
  let fallback: string | null = null;
  if (requested == null && autoApprove === undefined) {
    // As the route reads them: a file it can't read gives nothing
    const defaults = await resolveProjectDefaults(
      typeof projectId === "string" ? projectId : "uncategorized"
    ).catch(() => null);
    fallback = defaults?.permissionMode ?? null;
    agent ??= defaults?.agent;
  }
  // A shell has no permissions to skip
  if (agent === "shell") return null;
  const mode = normalizeMode(requested) ?? fallback;
  const wants = mode ? mode === FULL : !!autoApprove;
  return wants ? newFullAccessAction(own(body, "name")) : null;
}

/** POST /api/sessions/[id]/fork: the fork keeps the parent's full access */
export function forkAsk(request: Request): TierAAction | null {
  const parent = sessionOf(request);
  if (!parent || effectiveMode(parent) !== FULL) return null;
  return copyFullAccessAction(parent.id, actionContext(null));
}

/** POST /api/sessions/[id]/summarize: the fresh session keeps full access */
export function summarizeAsk(
  request: Request,
  body: unknown
): TierAAction | null {
  const given = own(body, "createFork");
  const createFork = given === undefined ? true : !!given;
  const session = sessionOf(request);
  if (!createFork || !session || effectiveMode(session) !== FULL) return null;
  return copyFullAccessAction(session.id, actionContext(null));
}

/**
 * POST /api/sessions/[id]/handoff: the new session gets the mode asked for,
 * else this one's (lib/handoff.ts)
 */
export function handoffAsk(
  request: Request,
  body: unknown
): TierAAction | null {
  const source = sessionOf(request);
  if (!source) return null;
  const mode =
    normalizeMode(own(body, "permissionMode")) ??
    normalizeMode(source.permission_mode) ??
    (source.auto_approve ? effectiveMode(source) : null);
  return mode === FULL
    ? copyFullAccessAction(source.id, actionContext(null))
    : null;
}

// ---------------------------------------------------------------------------
// A running session going up

/** Whether it runs, and what Claude's footer shows; tests pass their own */
export interface SessionIo {
  running(session: Session): Promise<boolean>;
  live(session: Session): Promise<Mode | null>;
}

const liveIo: SessionIo = { running: isRunning, live: readLiveMode };

// A raise the phone approved that waits for a restart (the mode route's
// "Restart now"): that one restart needn't ask again. One per session,
// spent by the restart, gone after PASS_MS or when the mode changes again
const PASS_MS = 30 * 60 * 1000;

const shared = globalThis as typeof globalThis & {
  __agentosRaisePass?: Map<string, { mode: Mode; at: number }>;
};
const passes = (shared.__agentosRaisePass ??= new Map());

/** The mode route: what the phone approved now waits for a restart */
export function notePendingApproved(sessionId: string, mode: Mode): void {
  passes.set(sessionId, { mode, at: Date.now() });
}

/** The mode route changed it without the phone: no pass */
export function forgetPendingApproved(sessionId: string): void {
  passes.delete(sessionId);
}

function hasPass(sessionId: string, mode: Mode): boolean {
  const pass = passes.get(sessionId);
  if (!pass) return false;
  if (Date.now() - pass.at > PASS_MS) {
    passes.delete(sessionId);
    return false;
  }
  return pass.mode === mode;
}

/** The restart went through: its pass is spent */
export const spendPendingApproved = forgetPendingApproved;

/**
 * POST /api/sessions/[id]/restart: Claude starts again with its stored
 * mode, a raise when that is more than it shows now (unreadable: counted
 * as "Ask first"). Not running, paused or settled: the route answers
 */
export async function restartAsk(
  request: Request,
  _body: unknown = null,
  io: SessionIo = liveIo
): Promise<TierAAction | null> {
  const session = sessionOf(request);
  if (!session || session.agent_type !== "claude") return null;
  if (isPaused(session) || isSettled(session)) return null;
  if (!(await io.running(session))) return null;
  const target = effectiveMode(session);
  const pending = normalizeMode(session.permission_pending);
  if (pending && pending === target && hasPass(session.id, pending))
    return null;
  const live = await io.live(session);
  if (!isEscalation(target, live ?? "manual")) return null;
  return raiseAction(session.id, target, actionContext(null));
}

/**
 * POST /api/sessions/[id]/keys {key: "shift-tab"}: in a Claude session
 * whose cycle has full access in it (Labs' liveFullAccess, or launched
 * with it), a press can land on it. In full access now: a press lowers it
 */
export async function keysAsk(
  request: Request,
  body: unknown,
  io: SessionIo = liveIo
): Promise<TierAAction | null> {
  if (own(body, "key") !== "shift-tab") return null;
  const session = sessionOf(request);
  if (!session || session.agent_type !== "claude") return null;
  const inCycle =
    parseLaunchCaps(session.launch_caps).allowBypassCycle ||
    effectiveMode(session) === FULL;
  if (!inCycle) return null;
  if (!(await io.running(session))) return null;
  if ((await io.live(session)) === FULL) return null;
  return cycleAction(session.id, actionContext(null));
}

// ---------------------------------------------------------------------------
// Machines and projects

const SHARE_RANK: Record<string, number> = { none: 0, some: 1, all: 2 };

/** PUT /api/machines/[id]/sync: only a share that grows */
export function syncAsk(request: Request, body: unknown): TierAAction | null {
  const id = segmentAfter(request, "machines");
  const machine = id ? machineById(id) : null;
  const after = cleanShare(body);
  if (!machine || !after) return null;
  const before = shareOf(machine);
  const projectName = (pid: string) => getProject(pid)?.name ?? null;
  if (SHARE_RANK[after.level] > SHARE_RANK[before.level])
    return shareAction(machine.name, after, projectName);
  if (after.level === "some" && before.level === "some") {
    const added = after.projects.filter((p) => !before.projects.includes(p));
    return added.length
      ? shareAction(
          machine.name,
          { level: "some", projects: added },
          projectName
        )
      : null;
  }
  return null;
}

/**
 * POST /api/machines/[id]/backups/[session]/take {settingsOk: true}: a copy
 * whose Claude settings can run commands by themselves
 */
export function takeAsk(request: Request, body: unknown): TierAAction | null {
  if (own(body, "settingsOk") !== true) return null;
  const machine = segmentAfter(request, "machines");
  const session = segmentAfter(request, "backups");
  if (!machine || !session) return null;
  const row = backupRow(machine, session);
  if (!row || row.has_settings !== 1) return null;
  return takeSettingsAction(row.name);
}

/**
 * PATCH /api/projects/[id]: hooks that gain or change a command (they run
 * in every Claude chat of the project), or a job rule that asks less.
 * Removing hooks or tightening the rule never asks
 */
export function projectPatchAsk(
  request: Request,
  body: unknown
): TierAAction | null {
  const id = segmentAfter(request, "projects");
  const project = id ? getProject(id) : undefined;
  if (!project) return null;
  const raw = own(body, "jobRule");
  const rule =
    raw === undefined || raw === null
      ? null
      : jobRuleAction(
          project.name,
          parseJobRule(project.job_rule),
          parseJobRule(raw)
        );
  const hooks = own(body, "hooks");
  if (hooks === undefined) return rule;
  const had = new Set(
    parseProjectHooks(project.hooks ?? null).map((h) => JSON.stringify(h))
  );
  const added = parseProjectHooks(hooks)
    .filter((h) => !had.has(JSON.stringify(h)))
    .map((h) => h.command);
  return hooksAction(project.name, added, rule) ?? rule;
}
