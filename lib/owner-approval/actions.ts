/**
 * Phone approval, Tier A: the owner-only changes that will need a
 * signature from the owner's phone over what exactly is being changed.
 * A closed table of kinds, the plain words the owner will be shown for
 * each, and the pure mapping from a request (method, path, parsed body) to
 * one of them, or null when the request is not Tier A.
 *
 * Turning something off or lowering a permission is never Tier A: only the
 * direction that hands out more. Pure: no server imports, so it can be
 * tested alone and shared with the page.
 */

import { FLAG_LABELS, FLAG_NAMES } from "../flag-names";
import { replyProblem } from "../pulls/thread-rules";

export const ACTION_KINDS = [
  "labs.flagOn",
  "machine.approve",
  "machine.pair",
  "machine.agents",
  "machine.agentsRaw",
  "machine.commands",
  "machine.usesHub",
  "machine.backup",
  "machine.several",
  "link.allowHub",
  "commands.here",
  "jobs.mode",
  "sim.chats",
  "pull.approve",
  "pull.merge",
  "pull.autofix",
  "pull.reply",
  "pull.resolve",
  "pull.unresolve",
  "pipeline.approve",
  "pipeline.new",
  "pipeline.trigger",
  "project.trust",
  "project.fullAccess",
  "session.fullAccess",
  "session.raise",
  "session.newFullAccess",
  "session.copyFullAccess",
  "session.cycle",
  "backup.takeSettings",
  "machine.share",
  "machine.follow",
  "project.jobRule",
  "claude.mcpAdd",
  "claude.plugin",
  "project.hooks",
  "claude.marketplace",
  "store.source",
  "browser.chats",
  "browser.allow",
  "browser.noSandbox",
  "browser.chrome",
  "push.destination",
  "sessions.killAll",
  "session.delete",
  "account.add",
  "account.remove",
  "file.delete",
  "agent.delete",
  "devices.signOut",
  "devices.signOutOthers",
  "todo.start",
  "approval.enrol",
  "approval.revoke",
  "approval.on",
  "approval.off",
  "approval.resetStart",
  "approval.resetCancel",
  "approval.resetDone",
] as const;

export type ActionKind = (typeof ACTION_KINDS)[number];

/** What the owner will be shown, with {param} filled from the action */
export const ACTION_TEMPLATES: Record<ActionKind, string> = {
  "labs.flagOn": "Turn on “{flags}” in Labs",
  "machine.approve": "Let {machine} link to this server",
  "machine.pair": "Make a code to link a new machine",
  "machine.agents": "Let chats here use {machine}",
  "machine.agentsRaw": "Let chats open a terminal and files on {machine}",
  "machine.commands": "Let chats run commands on {machine}",
  "machine.usesHub": "Let chats on {machine} use this server",
  "machine.backup": "Keep copies of the sessions on {machine} here",
  "machine.several": "Turn on {what} for {machine}",
  "link.allowHub": "Let chats on the server use this machine",
  "commands.here": "Let chats run commands on this server",
  "jobs.mode": "Let jobs on this machine run with “{mode}”",
  "sim.chats": "Let chats use the simulator on {machine}",
  "pull.approve": "Approve pull request #{number} in {repo}",
  "pull.merge": "Merge pull request #{number} in {repo}",
  "pull.autofix": "Turn on auto-fix for pull request #{number} in {repo}",
  "pull.reply":
    "Post this reply as you on pull request #{number} in {repo}, on {file}: {text}",
  "pull.resolve":
    "Resolve the review thread on {file} in pull request #{number} in {repo}",
  "pull.unresolve":
    "Reopen the review thread on {file} in pull request #{number} in {repo}",
  "pipeline.approve": "Approve pipeline “{file}” in {project}",
  "pipeline.new": "Save and approve a new pipeline in {project}",
  "pipeline.trigger":
    "Let pipeline “{file}” in {project} run by itself: {what}",
  "project.trust": "Trust the setup steps and scripts of {project}",
  "project.fullAccess": "Let new chats in {project} start with full access",
  "session.fullAccess": "Give {session} full access",
  "session.raise": "Raise {session} to “{mode}”",
  "session.newFullAccess": "Start {session} with full access",
  "session.copyFullAccess":
    "Start a new session from {session}, with full access",
  "session.cycle":
    "Press Shift+Tab in {session}, which can turn on full access",
  "backup.takeSettings":
    "Continue {session} here with Claude settings that run commands",
  "machine.share": "Give {machine} copies of {what}",
  "machine.follow": "Keep {machine}'s Claude setup matching this server's",
  "project.jobRule": "Let chats in {project} {what}",
  "claude.mcpAdd": "Add the MCP server “{name}” to Claude, running {command}",
  "claude.marketplace": "Add the plugin marketplace {repo}",
  "claude.plugin": "Let Claude load the plugin {plugin} ({what})",
  "project.hooks": "Let {project} run {what} in its Claude chats{also}",
  "store.source": "Get skills and agents from {repo}",
  "browser.chats": "Let chats use a browser",
  "browser.allow": "Let chats' browsers open {host} {where}",
  "browser.noSandbox": "Run the chats' browser without Chrome's sandbox",
  "browser.chrome": "Use {path} as the chats' browser",
  "push.destination": "Change where phone notifications go: {what}",
  "sessions.killAll": "Kill all sessions",
  "session.delete": "Delete session {session}",
  "account.add": "Add the AI account {label}, a new Claude sign-in",
  "account.remove": "Remove the AI account {account}",
  "file.delete": "Delete file {file}",
  "agent.delete": "Delete background agent {agent}",
  "devices.signOut": "Sign out a device",
  "devices.signOutOthers": "Sign out every other device",
  "todo.start": "Start to-do “{title}”",
  "approval.enrol": "Let {device} approve owner changes",
  "approval.revoke": "Stop {device} approving owner changes",
  "approval.on": "Ask your iPhone before owner changes",
  "approval.off": "Stop asking your iPhone before owner changes{also}",
  "approval.resetStart": "Start a phone approval reset: it completes {when}",
  "approval.resetCancel": "Cancel the phone approval reset",
  "approval.resetDone":
    "Phone approval was reset: ask-first is off and every phone was removed",
};

/** A short name for each kind, for the counts in Settings */
export const ACTION_NAMES: Record<ActionKind, string> = {
  "labs.flagOn": "Labs switches turned on",
  "machine.approve": "Machines let in",
  "machine.pair": "Codes to link a machine",
  "machine.agents": "Chats allowed on a machine",
  "machine.agentsRaw": "Terminal and files on a machine",
  "machine.commands": "Commands on a machine",
  "machine.usesHub": "Machines using this server",
  "machine.backup": "Copies of a machine's sessions",
  "machine.several": "Several machine switches",
  "link.allowHub": "Server chats allowed here",
  "commands.here": "Commands on this server",
  "jobs.mode": "Jobs given more freedom",
  "sim.chats": "Chats using the simulator",
  "pull.approve": "Pull requests approved",
  "pull.merge": "Pull requests merged",
  "pull.autofix": "Auto-fix turned on",
  "pull.reply": "Replies posted on pull requests",
  "pull.resolve": "Review threads resolved",
  "pull.unresolve": "Review threads reopened",
  "pipeline.approve": "Pipelines approved",
  "pipeline.new": "New pipelines",
  "pipeline.trigger": "Pipeline triggers turned on",
  "project.trust": "Projects trusted",
  "project.fullAccess": "Projects given full access",
  "session.fullAccess": "Full access given",
  "session.raise": "Permissions raised",
  "session.newFullAccess": "Sessions started with full access",
  "session.copyFullAccess": "Full access carried to a new session",
  "session.cycle": "Shift+Tab with full access in reach",
  "backup.takeSettings": "Copies continued with their settings",
  "machine.share": "Copies given to a machine",
  "machine.follow": "Machines kept matching",
  "project.jobRule": "Project job rules loosened",
  "claude.mcpAdd": "MCP servers added",
  "claude.marketplace": "Plugin marketplaces added",
  "claude.plugin": "Plugins installed, turned on or updated",
  "project.hooks": "Project hooks added or changed",
  "store.source": "Skill sources added",
  "browser.chats": "Chats' browser turned on",
  "browser.allow": "Sites allowed for chats",
  "browser.noSandbox": "Browser sandbox turned off",
  "browser.chrome": "Browser program changed",
  "push.destination": "Notification destinations",
  "sessions.killAll": "All sessions killed",
  "session.delete": "Sessions deleted",
  "account.add": "AI accounts added",
  "account.remove": "AI accounts removed",
  "file.delete": "Files deleted",
  "agent.delete": "Background agents deleted",
  "devices.signOut": "Devices signed out",
  "devices.signOutOthers": "Other devices signed out",
  "todo.start": "To-dos started",
  "approval.enrol": "Phones added for approval",
  "approval.revoke": "Phones removed from approval",
  "approval.on": "Phone approval turned on",
  "approval.off": "Phone approval turned off",
  "approval.resetStart": "Phone approval resets started",
  "approval.resetCancel": "Phone approval resets cancelled",
  "approval.resetDone": "Phone approval resets done",
};

export type ActionParams = Record<string, string | number>;

export interface TierAAction {
  kind: ActionKind;
  /** Only what the template needs, each value bounded (PARAM_MAX) */
  params: ActionParams;
}

export type NameKind = "machine" | "session" | "project" | "todo" | "account";

/** What a push settings change is compared with: never a secret */
export interface PushBefore {
  publicUrl: string;
  ntfy: { enabled: boolean; server: string; topic: string };
  apns: { enabled: boolean; teamId: string; keyId: string; bundleId: string };
}

/**
 * What the server knew just before the change, so a raise can be told from
 * a lowering. Every part is optional: without it, any "on" counts
 */
export interface ActionContext {
  flagsBefore?: Partial<Record<string, boolean>> | null;
  jobModeBefore?: string | null;
  sessionModeBefore?: (sessionId: string) => string | null;
  pushBefore?: PushBefore | null;
  /** A thing's name as the owner knows it, or null */
  name?: (what: NameKind, id: string) => string | null;
}

/** The longest any one parameter may be, in characters */
export const PARAM_MAX = 80;

// Control characters, zero-width and bidirectional overrides: a name
// can't hide or reorder what the owner reads
const UNSEEN =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** A string as a parameter: visible characters only, one line, bounded */
export function cleanParam(value: string, max = PARAM_MAX): string {
  const flat = value.replace(UNSEEN, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length > max
    ? chars.slice(0, max - 1).join("") + "…"
    : chars.join("");
}

/**
 * A pipeline trigger turned on, changed while on, or its runs an hour
 * raised (lib/pipelines/triggers-hub.ts reads which): what it will do,
 * e.g. "when main is pushed". Turning one off or removing it never asks
 */
export function triggerAction(
  file: string,
  project: string,
  what: string
): TierAAction {
  return {
    kind: "pipeline.trigger",
    params: {
      file: cleanParam(file),
      project: cleanParam(project),
      what: cleanParam(what, PARAM_MAX * 2),
    },
  };
}

/** The template with its parameters, as the owner will read it */
export function renderAction(action: TierAAction): string {
  return ACTION_TEMPLATES[action.kind].replace(
    /\{(\w+)\}/g,
    (_, key: string) => {
      const value = Object.prototype.hasOwnProperty.call(action.params, key)
        ? action.params[key]
        : "";
      return String(value);
    }
  );
}

export const isActionKind = (value: unknown): value is ActionKind =>
  (ACTION_KINDS as readonly unknown[]).includes(value);

// ---------------------------------------------------------------------------
// Reading bodies that may be anything

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** An own field only: never one from the prototype ("__proto__", "toString") */
function field(o: unknown, key: string): unknown {
  return isObj(o) && Object.prototype.hasOwnProperty.call(o, key)
    ? o[key]
    : undefined;
}

const isOn = (o: unknown, key: string) => field(o, key) === true;

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;

/** A path segment as the route reads it, or null when it can't be one */
function segment(raw: string): string | null {
  let value: string;
  try {
    value = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return value && value.length <= 256 && !/[/\\]/.test(value) ? value : null;
}

function nameOf(ctx: ActionContext, what: NameKind, id: string): string {
  let found: string | null = null;
  try {
    found = ctx.name?.(what, id) ?? null;
  } catch {
    found = null;
  }
  return cleanParam(found && found.trim() ? found : id);
}

const REPO_SLUG = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

function pullParams(
  repo: unknown,
  number: unknown
): { repo: string; number: number } | null {
  if (typeof repo !== "string" || !REPO_SLUG.test(repo)) return null;
  if (
    typeof number !== "number" ||
    !Number.isInteger(number) ||
    number < 1 ||
    number > 10_000_000
  )
    return null;
  return { repo: cleanParam(repo), number };
}

/** The last part of a path, as the owner would name the folder or file */
function baseName(value: string): string | null {
  const parts = value.replace(/[/\\]+$/, "").split(/[/\\]/);
  const last = parts[parts.length - 1];
  return last ? cleanParam(last) : null;
}

// ---------------------------------------------------------------------------
// Permission levels, lowest first

const SESSION_MODES = [
  "manual",
  "acceptEdits",
  "auto",
  "bypassPermissions",
] as const;
const SESSION_MODE_LABELS: Record<string, string> = {
  manual: "Ask first",
  acceptEdits: "Accept edits",
  auto: "Auto",
  bypassPermissions: "Full access",
};

const sessionMode = (v: unknown): string | null => {
  if (v === "default") return "manual";
  return (SESSION_MODES as readonly unknown[]).includes(v)
    ? (v as string)
    : null;
};

const JOB_MODES = ["manual", "acceptEdits", "auto"] as const;
const JOB_MODE_LABELS: Record<string, string> = {
  manual: "Ask first",
  acceptEdits: "Accept edits",
  auto: "Auto",
};

// ---------------------------------------------------------------------------
// The routes

/** What the hook must snapshot before the route changes it */
export type Snapshot = "flags" | "jobMode" | "push" | "sessionMode";

interface Route {
  method: string;
  path: RegExp;
  /** The kind is in the body: the hook needs the parsed body */
  body: boolean;
  snapshot?: Snapshot;
  derive: (
    m: string[],
    body: unknown,
    ctx: ActionContext,
    query: URLSearchParams
  ) => TierAAction | null;
}

const MACHINE_SWITCHES = [
  ["approve", "machine.approve", "linking"],
  ["agents", "machine.agents", "chats here using it"],
  ["agentsRaw", "machine.agentsRaw", "terminal and files"],
  ["commands", "machine.commands", "commands"],
  ["usesHub", "machine.usesHub", "its chats using this server"],
  ["backup", "machine.backup", "copies of its sessions"],
] as const;

function flagsOn(body: unknown, ctx: ActionContext): TierAAction | null {
  if (field(body, "key") !== "flags") return null;
  const value = field(body, "value");
  if (!isObj(value)) return null;
  const before = ctx.flagsBefore ?? null;
  const on = FLAG_NAMES.filter(
    (name) => isOn(value, name) && !(before && before[name] === true)
  );
  const flags = cleanParam(
    on.map((name) => FLAG_LABELS[name].label).join(", "),
    PARAM_MAX * 3
  );
  // Phone approval switched off (unknown before: counted as on) turns
  // every check off, so it says so first, with anything turned on beside it
  if (
    field(value, "phoneApproval") === false &&
    !(before && before.phoneApproval !== true)
  )
    return {
      kind: "approval.off",
      params: on.length
        ? {
            also: cleanParam(`, and turn on “${flags}” in Labs`, PARAM_MAX * 4),
          }
        : {},
    };
  if (!on.length) return null;
  return { kind: "labs.flagOn", params: { flags, count: on.length } };
}

function pushChanges(body: unknown, before: PushBefore | null): string[] {
  const what: string[] = [];
  const publicUrl = field(body, "publicUrl");
  if (typeof publicUrl === "string" && publicUrl.trim()) {
    if (!before || publicUrl !== before.publicUrl) what.push("link address");
  }
  const ntfy = field(body, "ntfy");
  if (isObj(ntfy) && field(ntfy, "enabled") !== false) {
    const changed =
      (field(ntfy, "enabled") === true && !before?.ntfy.enabled) ||
      (["server", "topic"] as const).some((key) => {
        const v = field(ntfy, key);
        return typeof v === "string" && (!before || v !== before.ntfy[key]);
      }) ||
      !!text(field(ntfy, "token"));
    if (changed) what.push("ntfy");
  }
  const apns = field(body, "apns");
  if (isObj(apns) && field(apns, "enabled") !== false) {
    const changed =
      (field(apns, "enabled") === true && !before?.apns.enabled) ||
      (["teamId", "keyId", "bundleId"] as const).some((key) => {
        const v = field(apns, key);
        return typeof v === "string" && (!before || v !== before.apns[key]);
      }) ||
      !!text(field(apns, "key"));
    if (changed) what.push("Apple push");
  }
  return what;
}

const PLUGIN_WORDS: Record<string, string> = {
  install: "install",
  enable: "turn on",
  update: "update",
};

const ROUTES: Route[] = [
  {
    method: "PUT",
    path: /^\/api\/preferences$/,
    body: true,
    snapshot: "flags",
    derive: (_m, body, ctx) => flagsOn(body, ctx),
  },
  {
    method: "PATCH",
    path: /^\/api\/preferences$/,
    body: true,
    snapshot: "flags",
    derive: (_m, body, ctx) => flagsOn(body, ctx),
  },
  {
    method: "PATCH",
    path: /^\/api\/machines\/([^/]+)$/,
    body: true,
    derive: ([raw], body, ctx): TierAAction | null => {
      const id = segment(raw);
      if (!id) return null;
      const on = MACHINE_SWITCHES.filter(([key]) => isOn(body, key));
      if (!on.length) return null;
      const machine = nameOf(ctx, "machine", id);
      if (on.length === 1) return { kind: on[0][1], params: { machine } };
      return {
        kind: "machine.several",
        params: {
          machine,
          what: cleanParam(on.map(([, , words]) => words).join(", "), 200),
        },
      };
    },
  },
  {
    method: "POST",
    path: /^\/api\/machines\/pair$/,
    body: false,
    derive: () => ({ kind: "machine.pair", params: {} }),
  },
  {
    method: "PUT",
    path: /^\/api\/link\/agents$/,
    body: true,
    derive: (_m, body) =>
      isOn(body, "allowed") ? { kind: "link.allowHub", params: {} } : null,
  },
  {
    method: "PUT",
    path: /^\/api\/commands\/settings$/,
    body: true,
    derive: (_m, body) =>
      isOn(body, "here") ? { kind: "commands.here", params: {} } : null,
  },
  {
    method: "PUT",
    path: /^\/api\/jobs\/settings$/,
    body: true,
    snapshot: "jobMode",
    derive: (_m, body, ctx) => {
      const mode = field(body, "mode");
      const to = (JOB_MODES as readonly unknown[]).indexOf(mode);
      if (to < 0) return null;
      const from = Math.max(
        0,
        (JOB_MODES as readonly unknown[]).indexOf(ctx.jobModeBefore ?? "manual")
      );
      if (to <= from) return null;
      return {
        kind: "jobs.mode",
        params: { mode: JOB_MODE_LABELS[mode as string] },
      };
    },
  },
  {
    method: "POST",
    path: /^\/api\/sim\/settings$/,
    body: true,
    derive: (_m, body, ctx) => {
      const machineId = field(body, "machineId");
      if (!isOn(body, "chats") || typeof machineId !== "string") return null;
      if (!/^m_[0-9a-f]{12}$/.test(machineId)) return null;
      return {
        kind: "sim.chats",
        params: { machine: nameOf(ctx, "machine", machineId) },
      };
    },
  },
  {
    method: "POST",
    path: /^\/api\/pulls\/approve$/,
    body: true,
    derive: (_m, body) => {
      const pull = pullParams(field(body, "repo"), field(body, "number"));
      return pull ? { kind: "pull.approve", params: pull } : null;
    },
  },
  {
    method: "POST",
    path: /^\/api\/pulls\/merge$/,
    body: true,
    derive: (_m, body) => {
      const pull = pullParams(field(body, "repo"), field(body, "number"));
      return pull ? { kind: "pull.merge", params: pull } : null;
    },
  },
  {
    method: "POST",
    path: /^\/api\/pulls\/autofix$/,
    body: true,
    derive: (_m, body) => {
      if (!isOn(body, "on")) return null;
      const pull = pullParams(field(body, "repo"), field(body, "number"));
      return pull ? { kind: "pull.autofix", params: pull } : null;
    },
  },
  {
    // The reply is shown exactly as it will be posted: one the route would
    // refuse (empty, too long, hidden characters) is never asked about
    method: "POST",
    path: /^\/api\/pulls\/thread$/,
    body: true,
    derive: (_m, body) => {
      // Every number the route takes (it allows more than pullParams)
      const repo = field(body, "repo");
      const number = field(body, "number");
      if (typeof repo !== "string" || !REPO_SLUG.test(repo)) return null;
      if (typeof number !== "number" || !Number.isSafeInteger(number))
        return null;
      if (number < 1) return null;
      const pull = { repo: cleanParam(repo), number };
      const where = field(body, "path");
      if (typeof where !== "string" || !where) return null;
      const file = cleanParam(where, PARAM_MAX * 2);
      const action = field(body, "action");
      if (action === "reply") {
        const reply = field(body, "text");
        if (typeof reply !== "string" || replyProblem(reply)) return null;
        return { kind: "pull.reply", params: { ...pull, file, text: reply } };
      }
      if (action === "resolve")
        return { kind: "pull.resolve", params: { ...pull, file } };
      if (action === "unresolve")
        return { kind: "pull.unresolve", params: { ...pull, file } };
      return null;
    },
  },
  {
    method: "POST",
    path: /^\/api\/git\/pr\/(\d{1,8})\/merge$/,
    body: true,
    derive: ([n], body) => {
      const folder = text(field(body, "path"));
      const repo = folder ? baseName(folder) : null;
      const number = Number(n);
      if (!repo || !Number.isInteger(number) || number < 1) return null;
      return { kind: "pull.merge", params: { repo, number } };
    },
  },
  {
    // A comment or a request for changes is not Tier A
    method: "POST",
    path: /^\/api\/git\/pr\/(\d{1,8})\/review$/,
    body: true,
    derive: ([n], body) => {
      if (field(body, "event") !== "APPROVE") return null;
      const folder = text(field(body, "path"));
      const repo = folder ? baseName(folder) : null;
      const number = Number(n);
      if (!repo || !Number.isInteger(number) || number < 1) return null;
      return { kind: "pull.approve", params: { repo, number } };
    },
  },
  {
    method: "POST",
    path: /^\/api\/pipelines\/([^/]+)$/,
    body: true,
    derive: ([raw], body, ctx) => {
      const file = segment(raw);
      const project = text(field(body, "project"));
      if (!file || !project || field(body, "op") !== "approve") return null;
      return {
        kind: "pipeline.approve",
        params: {
          file: cleanParam(file),
          project: nameOf(ctx, "project", project),
        },
      };
    },
  },
  {
    // The owner's save approves the version saved (a chat's never reaches
    // the owner's guard)
    method: "PUT",
    path: /^\/api\/pipelines\/([^/]+)$/,
    body: true,
    derive: ([raw], body, ctx) => {
      const file = segment(raw);
      const project = text(field(body, "project"));
      if (!file || !project) return null;
      return {
        kind: "pipeline.approve",
        params: {
          file: cleanParam(file),
          project: nameOf(ctx, "project", project),
        },
      };
    },
  },
  {
    // An approve step in a pipeline run: approving lets the run go on (a
    // rejection is not Tier A)
    method: "POST",
    path: /^\/api\/pipeline-runs\/([^/]+)$/,
    body: true,
    derive: (_m, body, ctx) => {
      if (field(body, "answer") !== "approve") return null;
      const file = text(field(body, "file"));
      const project = text(field(body, "project"));
      if (!file || !project) return null;
      return {
        kind: "pipeline.approve",
        params: {
          file: cleanParam(file),
          project: nameOf(ctx, "project", project),
        },
      };
    },
  },
  {
    method: "POST",
    path: /^\/api\/pipelines$/,
    body: true,
    derive: (_m, body, ctx) => {
      const project = text(field(body, "project"));
      if (!project) return null;
      return {
        kind: "pipeline.new",
        params: { project: nameOf(ctx, "project", project) },
      };
    },
  },
  {
    method: "POST",
    path: /^\/api\/projects\/([^/]+)\/trust$/,
    body: false,
    derive: ([raw], _body, ctx) => {
      const id = segment(raw);
      return id
        ? {
            kind: "project.trust",
            params: { project: nameOf(ctx, "project", id) },
          }
        : null;
    },
  },
  {
    method: "PUT",
    path: /^\/api\/projects\/([^/]+)\/config$/,
    body: true,
    derive: ([raw], body, ctx) => {
      const id = segment(raw);
      const mode = field(
        field(field(body, "config"), "defaults"),
        "permissionMode"
      );
      if (!id || !isOn(body, "allowFullAccess") || mode !== "bypassPermissions")
        return null;
      return {
        kind: "project.fullAccess",
        params: { project: nameOf(ctx, "project", id) },
      };
    },
  },
  {
    method: "POST",
    path: /^\/api\/sessions\/([^/]+)\/permission-mode$/,
    body: true,
    snapshot: "sessionMode",
    derive: ([raw], body, ctx): TierAAction | null => {
      const id = segment(raw);
      const mode = sessionMode(field(body, "mode"));
      if (!id || !mode) return null;
      const session = nameOf(ctx, "session", id);
      if (mode === "bypassPermissions")
        return { kind: "session.fullAccess", params: { session } };
      let before: string | null = null;
      try {
        before = sessionMode(ctx.sessionModeBefore?.(id) ?? null);
      } catch {
        before = null;
      }
      const from = SESSION_MODES.indexOf(
        (before ?? "manual") as (typeof SESSION_MODES)[number]
      );
      const to = SESSION_MODES.indexOf(mode as (typeof SESSION_MODES)[number]);
      if (to <= from) return null;
      return {
        kind: "session.raise",
        params: { session, mode: SESSION_MODE_LABELS[mode] },
      };
    },
  },
  {
    method: "PUT",
    path: /^\/api\/push$/,
    body: true,
    snapshot: "push",
    derive: (_m, body, ctx) => {
      if (!isObj(body)) return null;
      const what = pushChanges(body, ctx.pushBefore ?? null);
      return what.length
        ? { kind: "push.destination", params: { what: what.join(", ") } }
        : null;
    },
  },
  {
    method: "POST",
    path: /^\/api\/tmux\/kill-all$/,
    body: false,
    derive: () => ({ kind: "sessions.killAll", params: {} }),
  },
  {
    method: "DELETE",
    path: /^\/api\/sessions\/([^/]+)$/,
    body: false,
    derive: ([raw], _body, ctx) => {
      const id = segment(raw);
      return id
        ? {
            kind: "session.delete",
            params: { session: nameOf(ctx, "session", id) },
          }
        : null;
    },
  },
  {
    // Labs' AI accounts: a new sign-in chats can run under
    method: "POST",
    path: /^\/api\/ai-accounts$/,
    body: true,
    derive: (_m, body) => {
      const label = text(field(body, "label"));
      return label
        ? { kind: "account.add", params: { label: cleanParam(label) } }
        : null;
    },
  },
  {
    method: "DELETE",
    path: /^\/api\/ai-accounts\/([^/]+)$/,
    body: false,
    derive: ([raw], _body, ctx) => {
      const id = segment(raw);
      return id
        ? {
            kind: "account.remove",
            params: { account: nameOf(ctx, "account", id) },
          }
        : null;
    },
  },
  {
    method: "DELETE",
    path: /^\/api\/files\/content$/,
    body: false,
    derive: (_m, _body, _ctx, query) => {
      const path = text(query.get("path"));
      const file = path ? baseName(path) : null;
      return file ? { kind: "file.delete", params: { file } } : null;
    },
  },
  {
    // Stopping one keeps its conversation; ?remove=1 deletes it
    method: "DELETE",
    path: /^\/api\/background-agents\/([^/]+)$/,
    body: false,
    derive: ([raw], _body, _ctx, query) => {
      const id = segment(raw);
      if (!id || query.get("remove") !== "1") return null;
      return { kind: "agent.delete", params: { agent: cleanParam(id) } };
    },
  },
  {
    method: "POST",
    path: /^\/api\/devices$/,
    body: true,
    derive: (_m, body) => {
      if (text(field(body, "end")))
        return { kind: "devices.signOut", params: {} };
      if (isOn(body, "endOthers"))
        return { kind: "devices.signOutOthers", params: {} };
      return null;
    },
  },
  {
    // Owner-started workers skip permission prompts (lib/orchestration.ts);
    // the gate only asks for the owner's page, which is when they do
    method: "POST",
    path: /^\/api\/orchestrate\/spawn$/,
    body: true,
    derive: (_m, body, ctx) => {
      const conductor = text(field(body, "conductorSessionId"));
      return {
        kind: "session.newFullAccess",
        params: {
          session: conductor
            ? cleanParam(`a worker for ${nameOf(ctx, "session", conductor)}`)
            : "a worker session",
        },
      };
    },
  },
  {
    // An MCP server added runs in every later Claude chat it is scoped to
    method: "POST",
    path: /^\/api\/claude-cli$/,
    body: true,
    derive: (_m, body) => {
      if (field(body, "action") !== "mcp-add") return null;
      const args = field(body, "args");
      const name = text(field(args, "name"));
      const command = text(field(args, "command"));
      if (!name || !command) return null;
      const rest = field(args, "cmdArgs");
      const words = [
        command,
        ...(Array.isArray(rest)
          ? rest.filter((a): a is string => typeof a === "string")
          : []),
      ].join(" ");
      return {
        kind: "claude.mcpAdd",
        params: { name: cleanParam(name), command: cleanParam(words) },
      };
    },
  },
  {
    method: "POST",
    path: /^\/api\/plugins\/marketplace$/,
    body: true,
    derive: (_m, body) => {
      const repo = text(field(body, "repo"));
      return repo
        ? { kind: "claude.marketplace", params: { repo: cleanParam(repo) } }
        : null;
    },
  },
  {
    // Uninstalling or turning one off takes code away: never asks
    method: "POST",
    path: /^\/api\/plugins\/([^/]+)$/,
    body: true,
    derive: ([raw], body) => {
      const name = segment(raw);
      if (!name || name === "marketplace" || name === "sync") return null;
      const what = PLUGIN_WORDS[String(field(body, "action"))];
      return what
        ? {
            kind: "claude.plugin",
            params: { plugin: cleanParam(name), what },
          }
        : null;
    },
  },
  {
    method: "POST",
    path: /^\/api\/store\/sources$/,
    body: true,
    derive: (_m, body) => {
      const repo = text(field(body, "repo"));
      return repo && text(field(body, "type"))
        ? { kind: "store.source", params: { repo: cleanParam(repo) } }
        : null;
    },
  },
  {
    // One change at a time; turning things off or removing a site never asks
    method: "POST",
    path: /^\/api\/browser\/settings$/,
    body: true,
    derive: (_m, body, ctx): TierAAction | null => {
      if (!isObj(body) || Object.keys(body).length !== 1) return null;
      if (isOn(body, "chats")) return { kind: "browser.chats", params: {} };
      if (isOn(body, "noSandbox"))
        return { kind: "browser.noSandbox", params: {} };
      const path = text(field(body, "chromePath"));
      if (path)
        return { kind: "browser.chrome", params: { path: cleanParam(path) } };
      const allow = field(body, "allow");
      const host = text(field(allow, "host"));
      if (!host) return null;
      const project = text(field(allow, "projectId"));
      return {
        kind: "browser.allow",
        params: {
          host: cleanParam(host),
          where: project
            ? cleanParam(`in ${nameOf(ctx, "project", project)}`)
            : "in every project",
        },
      };
    },
  },
  {
    // "Keep matching": this server's skills, commands, agents and plugins
    // go on to the machine by themselves from then on
    method: "POST",
    path: /^\/api\/machines\/([^/]+)\/claude-setup$/,
    body: true,
    derive: ([raw], body, ctx) => {
      const id = segment(raw);
      if (!id || !isOn(body, "follow")) return null;
      return {
        kind: "machine.follow",
        params: { machine: nameOf(ctx, "machine", id) },
      };
    },
  },
  {
    method: "POST",
    path: /^\/api\/todos\/([^/]+)\/start$/,
    body: false,
    derive: ([raw], _body, ctx) => {
      const id = segment(raw);
      return id
        ? { kind: "todo.start", params: { title: nameOf(ctx, "todo", id) } }
        : null;
    },
  },
];

function findRoute(
  method: string,
  pathname: string
): { route: Route; m: string[] } | null {
  const verb = method.toUpperCase();
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  for (const route of ROUTES) {
    if (route.method !== verb) continue;
    const match = route.path.exec(path);
    if (match) return { route, m: match.slice(1) };
  }
  return null;
}

/**
 * Whether this method and path can be Tier A at all, and what the hook
 * needs to decide: the body, and what to snapshot before the route runs
 */
export function matchTierARoute(
  method: string,
  pathname: string
): { body: boolean; snapshot: Snapshot | null } | null {
  const found = findRoute(method, pathname);
  return found
    ? { body: found.route.body, snapshot: found.route.snapshot ?? null }
    : null;
}

/**
 * The Tier A action this request asks for, or null. `target` is the path
 * with its query (a full URL works too); `body` the route's parsed body,
 * or null where the route takes none
 */
export function deriveAction(
  method: string,
  target: string,
  body: unknown,
  ctx: ActionContext = {}
): TierAAction | null {
  let url: URL;
  try {
    url = new URL(target, "http://agentos.invalid");
  } catch {
    return null;
  }
  const found = findRoute(method, url.pathname);
  if (!found) return null;
  try {
    return found.route.derive(found.m, body, ctx, url.searchParams);
  } catch {
    return null;
  }
}

/**
 * Full access asked for by a route of lib/permission-guard.ts (a new
 * session, a fork, a summary's fork, a launch or restart with it)
 */
export function fullAccessAction(
  sessionId: string,
  ctx: ActionContext = {}
): TierAAction {
  let found: string | null = null;
  try {
    found = ctx.name?.("session", sessionId) ?? null;
  } catch {
    found = null;
  }
  return {
    kind: "session.fullAccess",
    params: {
      session: cleanParam(found && found.trim() ? found : "a new session"),
    },
  };
}

// ---------------------------------------------------------------------------
// The routes that read the server before they can tell (raise.ts): their
// words, built here so the page, the phone and the tests share them

/** A session's name as the owner knows it, or `fallback` */
function sessionWords(
  ctx: ActionContext,
  id: string | null,
  fallback: string
): string {
  if (!id) return fallback;
  let found: string | null = null;
  try {
    found = ctx.name?.("session", id) ?? null;
  } catch {
    found = null;
  }
  return cleanParam(found && found.trim() ? found : fallback);
}

/** A new session that starts with full access, by the name it was given */
export function newFullAccessAction(name: unknown): TierAAction {
  const given = text(name);
  return {
    kind: "session.newFullAccess",
    params: { session: given ? cleanParam(given) : "a new session" },
  };
}

/** A fork, a fresh start from a summary or a handoff that keeps full access */
export function copyFullAccessAction(
  fromId: string,
  ctx: ActionContext = {}
): TierAAction {
  return {
    kind: "session.copyFullAccess",
    params: { session: sessionWords(ctx, fromId, "a session") },
  };
}

/**
 * A session going up to `mode` (a restart that applies its stored mode):
 * full access in its own words, any other raise as the mode route says it
 */
export function raiseAction(
  sessionId: string,
  mode: string,
  ctx: ActionContext = {}
): TierAAction | null {
  const to = sessionMode(mode);
  if (!to || to === "manual") return null;
  const session = sessionWords(ctx, sessionId, "a session");
  return to === "bypassPermissions"
    ? { kind: "session.fullAccess", params: { session } }
    : {
        kind: "session.raise",
        params: { session, mode: SESSION_MODE_LABELS[to] },
      };
}

/** Shift+Tab in a session whose cycle has full access in it */
export function cycleAction(
  sessionId: string,
  ctx: ActionContext = {}
): TierAAction {
  return {
    kind: "session.cycle",
    params: { session: sessionWords(ctx, sessionId, "a session") },
  };
}

/** Continuing a machine's copy here with the settings it carries */
export function takeSettingsAction(sessionName: string | null): TierAAction {
  return {
    kind: "backup.takeSettings",
    params: {
      session: cleanParam(
        sessionName && sessionName.trim() ? sessionName : "a session"
      ),
    },
  };
}

/** A machine given copies of more of this server's sessions */
export function shareAction(
  machine: string,
  share: { level: string; projects: readonly string[] },
  projectName: (id: string) => string | null = () => null
): TierAAction | null {
  let what: string;
  if (share.level === "all") what = "every project's sessions";
  else if (share.level === "some" && share.projects.length) {
    const names = share.projects.map((id) => projectName(id) ?? id);
    what =
      names.length === 1
        ? `the sessions of ${names[0]}`
        : `the sessions of ${names.length} projects`;
  } else return null;
  return {
    kind: "machine.share",
    params: { machine: cleanParam(machine), what: cleanParam(what) },
  };
}

/** A project's job rule, only in the direction that asks less */
export function jobRuleAction(
  project: string,
  before: { send: string; off: string },
  after: { send: string; off: string }
): TierAAction | null {
  const what: string[] = [];
  if (before.send === "ask" && after.send === "auto")
    what.push("send work to other machines without asking");
  if (before.off === "wait" && after.off === "actions")
    what.push("use GitHub Actions when a machine is off");
  if (!what.length) return null;
  return {
    kind: "project.jobRule",
    params: {
      project: cleanParam(project),
      what: cleanParam(what.join(", and "), PARAM_MAX * 2),
    },
  };
}

/**
 * A project's hooks gaining or changing a command (`added`: each new or
 * changed one's command), with a loosened job rule in the same save
 */
export function hooksAction(
  project: string,
  added: readonly string[],
  jobRule: TierAAction | null = null
): TierAAction | null {
  if (!added.length) return null;
  const what =
    added.length === 1
      ? `“${cleanParam(added[0], PARAM_MAX - 2)}”`
      : `${added.length} new or changed commands`;
  return {
    kind: "project.hooks",
    params: {
      project: cleanParam(project),
      what,
      also:
        jobRule && typeof jobRule.params.what === "string"
          ? cleanParam(
              `, and let its chats ${jobRule.params.what}`,
              PARAM_MAX * 3
            )
          : "",
    },
  };
}
