/**
 * The steps of a saved pipeline beyond a command and the simulator's
 * "uses" steps, the pure parts:
 *
 *   agent        a task given to Claude on the pipeline's machine, in the
 *                run's one copy of the code, the way a job runs there (its
 *                permission mode, its "agents" switch); its answer is the
 *                step's output
 *   approve      a question the owner answers on the run page; the run
 *                waits ("Waiting for you") until they approve or reject it,
 *                or it times out
 *   screenshots  a picture of the run's simulator in each fold pose
 *
 * and a command or agent step's "report": where its JUnit test report is.
 * Every field is checked one by one and written back in one order, so it
 * is part of the bytes that are hashed and approved: changing any of it
 * needs the owner's approval again. Also the steps as the hub sends them
 * to a machine (checked again there), and every sentence. Client-safe.
 */

import { CHAT_POSES, isBundleId, type ChatPose } from "../sim/chat-types";
import { cleanReportPattern } from "./junit";
import { cleanOpenUrl } from "./sim-steps";
import {
  AGENT_TASK_MAX,
  FOLD_POSES,
  HOURS_DEFAULT,
  HOURS_MAX,
  PIPELINE_REFUSALS as R,
  PL_ID,
  QUESTION_MAX,
  REPORT_MAX,
  STEPS_MAX,
  type ExtraKind,
  type FoldPose,
  type PipelineStepDef,
  type PoseShotsDef,
} from "./types";

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** The key that makes a step each kind */
export const EXTRA_KEY: Record<ExtraKind, "agent" | "approve" | "screenshots"> =
  {
    agent: "agent",
    approve: "approve",
    poses: "screenshots",
  };

/** The keys each kind may hold besides its name */
export const EXTRA_FIELDS: Record<ExtraKind, readonly string[]> = {
  agent: ["agent", "minutes", "keepGoing", "keep", "report"],
  approve: ["approve", "hours"],
  poses: ["screenshots"],
};

/** Every key only these kinds hold */
export const EXTRA_ONLY_KEYS = ["agent", "approve", "hours", "screenshots"];

/** A step's own words in a refusal: "an agent step" */
export const EXTRA_WORDS: Record<ExtraKind, string> = {
  agent: "an agent step",
  approve: "an approve step",
  poses: "a screenshots step",
};

/** Which of these kinds a step's object is; null: none of them */
export function extraKindOf(v: Record<string, unknown>): ExtraKind | null {
  if (v.agent !== undefined) return "agent";
  if (v.approve !== undefined) return "approve";
  if (v.screenshots !== undefined) return "poses";
  return null;
}

/** The kind of a parsed step; null: a command or a "uses" step */
export function extraKind(s: PipelineStepDef): ExtraKind | null {
  if (s.agent !== undefined) return "agent";
  if (s.approve !== undefined) return "approve";
  if (s.screenshots !== undefined) return "poses";
  return null;
}

export const isAgentStep = (s: PipelineStepDef) => s.agent !== undefined;
export const isApproveStep = (s: PipelineStepDef) => s.approve !== undefined;
export const isPoseStep = (s: PipelineStepDef) => s.screenshots !== undefined;

const BLANK = /\p{Default_Ignorable_Code_Point}|⠀/u;
// eslint-disable-next-line no-control-regex
const CONTROL_BUT_LINES = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const ODD_SPACE = /[^\P{White_Space} \t\n]/u;

/** A task's text: plain, at most AGENT_TASK_MAX, nothing that draws as blank */
export function cleanTask(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim() || v.length > AGENT_TASK_MAX)
    return null;
  if (v.trim() !== v) return null;
  if (CONTROL_BUT_LINES.test(v) || ODD_SPACE.test(v) || BLANK.test(v))
    return null;
  if (/\n{4,}/.test(v) || / {41,}/.test(v)) return null;
  return v;
}

/** A question: one line, at most QUESTION_MAX */
export function cleanQuestion(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim() || v.length > QUESTION_MAX)
    return null;
  if (v.trim() !== v || /\s\s/.test(v) || /[\n\t]/.test(v)) return null;
  if (CONTROL_BUT_LINES.test(v) || ODD_SPACE.test(v) || BLANK.test(v))
    return null;
  return v;
}

export const cleanReport = (v: unknown) => cleanReportPattern(v, REPORT_MAX);

const SCREEN_KEYS = ["app", "scheme", "poses"];

export type ExtraCheck =
  | { ok: true; fields: Partial<PipelineStepDef> }
  | { ok: false; error: string; key: string };

const fail = (error: string, key: string): ExtraCheck => ({
  ok: false,
  error,
  key,
});

function cleanPoseShots(v: unknown): ExtraCheck {
  if (!isObject(v)) return fail(R.poses_object, "screenshots");
  for (const k of Object.keys(v))
    if (!SCREEN_KEYS.includes(k))
      return fail(R.extra_key(k, "a screenshots step"), "screenshots");
  const out: PoseShotsDef = { poses: "all" };
  if (v.poses === "all") out.poses = "all";
  else if (
    Array.isArray(v.poses) &&
    v.poses.length > 0 &&
    v.poses.length <= FOLD_POSES.length &&
    v.poses.every((p) => (FOLD_POSES as readonly unknown[]).includes(p)) &&
    new Set(v.poses).size === v.poses.length
  )
    out.poses = v.poses as FoldPose[];
  else return fail(R.poses_list, "screenshots");
  if (v.app !== undefined && v.scheme !== undefined)
    return fail(R.poses_both, "screenshots");
  if (v.app !== undefined) {
    if (!isBundleId(v.app)) return fail(R.poses_app, "screenshots");
    out.app = v.app;
  }
  if (v.scheme !== undefined) {
    const url = cleanOpenUrl(v.scheme);
    if (!url) return fail(R.poses_scheme, "screenshots");
    out.scheme = url;
  }
  return { ok: true, fields: { screenshots: out } };
}

/**
 * The fields of an agent, approve or screenshots step, checked; the def it
 * becomes leaves out defaults. minutes, keepGoing and keep of an agent step
 * are checked by the caller, as a command step's are
 */
export function cleanExtraFields(
  value: Record<string, unknown>,
  kind: ExtraKind
): ExtraCheck {
  const own = EXTRA_FIELDS[kind];
  for (const key of Object.keys(value)) {
    if (key === "name") continue;
    if (!own.includes(key))
      return fail(R.extra_key(key, EXTRA_WORDS[kind]), key);
  }
  if (kind === "agent") {
    const task = cleanTask(value.agent);
    if (!task) return fail(R.agent_text, "agent");
    return { ok: true, fields: { agent: task } };
  }
  if (kind === "approve") {
    const question = cleanQuestion(value.approve);
    if (!question) return fail(R.approve_text, "approve");
    const fields: Partial<PipelineStepDef> = { approve: question };
    if (value.hours !== undefined) {
      const h = value.hours;
      if (
        typeof h !== "number" ||
        !Number.isInteger(h) ||
        h < 1 ||
        h > HOURS_MAX
      )
        return fail(R.hours, "hours");
      if (h !== HOURS_DEFAULT) fields.hours = h;
    }
    return { ok: true, fields };
  }
  return cleanPoseShots(value.screenshots);
}

/** An agent or approve or screenshots step's own fields as AgentOS writes them */
export function serializeExtraFields(
  s: PipelineStepDef
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (s.agent !== undefined) out.agent = s.agent;
  if (s.approve !== undefined) {
    out.approve = s.approve;
    if (s.hours !== undefined && s.hours !== HOURS_DEFAULT) out.hours = s.hours;
  }
  if (s.screenshots !== undefined) {
    const shots: Record<string, unknown> = {};
    if (s.screenshots.app !== undefined) shots.app = s.screenshots.app;
    if (s.screenshots.scheme !== undefined) shots.scheme = s.screenshots.scheme;
    shots.poses = s.screenshots.poses;
    out.screenshots = shots;
  }
  return out;
}

// ---- words ----

export const POSE_NAMES: Record<FoldPose, string> = {
  closed: "closed",
  open: "open",
  tabletop: "tabletop",
  book: "book",
  tent: "tent",
};

/** The poses AgentOS can set today: those a chat can (lib/sim/chat-types.ts) */
export const SETTABLE_POSES: readonly ChatPose[] = CHAT_POSES;
export const canSetPose = (p: FoldPose): p is ChatPose =>
  (SETTABLE_POSES as readonly string[]).includes(p);

/** The poses a step takes, in the file's order; "all": every pose AgentOS can set */
export function posesOf(def: PoseShotsDef): FoldPose[] {
  return def.poses === "all"
    ? FOLD_POSES.filter((p) => canSetPose(p))
    : [...def.poses];
}

const listWords = (items: readonly string[]) =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

const hoursWords = (h: number) => (h === 1 ? "an hour" : `${h} hours`);

/** What the step does, in the words the owner reads before approving or running it */
export function extraStepWords(s: PipelineStepDef): string {
  if (s.agent !== undefined)
    return "Gives this task to Claude on the pipeline's machine, in the run's copy of the code, the way a job runs there. Its answer is the step's output.";
  if (s.approve !== undefined)
    return `Waits for you to approve or reject: "${s.approve}". If nobody answers in ${hoursWords(s.hours ?? HOURS_DEFAULT)}, the run fails.`;
  if (s.screenshots !== undefined) {
    const first = s.screenshots.app
      ? ` after opening ${s.screenshots.app}`
      : s.screenshots.scheme
        ? ` after opening ${s.screenshots.scheme}`
        : "";
    return `Takes a screenshot of the run's simulator in each pose${first}: ${listWords(
      posesOf(s.screenshots).map((p) => POSE_NAMES[p])
    )}.`;
  }
  return "";
}

/** Short, for a row: "Asks Claude", "Waits for you", "Takes 3 screenshots" */
export function extraStepShort(s: PipelineStepDef): string {
  if (s.agent !== undefined) return "Gives Claude a task";
  if (s.approve !== undefined) return "Waits for your approval";
  const n = s.screenshots ? posesOf(s.screenshots).length : 0;
  return `Takes ${n} ${n === 1 ? "screenshot" : "screenshots"}, one per pose`;
}

// ---- approve ----

export const APPROVE_WORDS = {
  waiting: (q: string) => `Waiting for you: ${q}`,
  approved: "You approved it.",
  rejected: "You rejected it",
  timeout: "Nobody answered in time",
  not_asking: "This step isn't waiting for an answer.",
  owner_only: "Only you can answer this, on the run page.",
  which: "Approve or reject?",
  changed: "This run changed since you opened it. Look at it again.",
} as const;

/** When an approve step stops waiting */
export const approveUntil = (startedAt: number, s: PipelineStepDef) =>
  startedAt + (s.hours ?? HOURS_DEFAULT) * 3_600_000;

// ---- agent ----

export const AGENT_WORDS = {
  not_linked:
    "Agent steps run on a linked machine, the way jobs do. Set this pipeline's machine to one.",
  agents_off: (m: string) =>
    `${m} doesn't take work from this server. Turn on "Let sessions on this server use it" for ${m} in Settings, Machines.`,
  old: (m: string) =>
    `Update AgentOS on ${m} to run agent steps. It updates itself within a few minutes of this server.`,
  off_here: (m: string) =>
    `${m} doesn't allow work from its server now. Check its switches in Settings, Machines.`,
  start_failed: "Claude couldn't start on this machine.",
  gone: "Its Claude session stopped before it finished.",
  claude: (said: string) =>
    `Claude couldn't work on this machine. It said: ${said}`,
  timeout: "It took longer than its time limit.",
  stopped: "It was stopped.",
  failed: "Something went wrong on the machine. Run it again.",
  waiting: (m: string, q: string) => `Waiting for you on ${m}: ${q}`,
  working: (m: string) => `Claude is working on ${m}`,
  starting: (m: string) => `Starting Claude on ${m}`,
  answered: "Claude answered",
} as const;

/** The start of every line AgentOS writes in an agent step's output */
export const AGENT_LINE = "AgentOS: ";

/**
 * The command an agent or screenshots step's command run says it runs. A
 * machine that can run the step never runs it in a shell; an older one,
 * were it ever sent one, fails with these words instead of passing
 */
export const AGENT_COMMAND =
  'echo "This step gives Claude a task. Update AgentOS on this machine to run it." >&2; exit 3';
export const POSES_COMMAND =
  'echo "This step takes screenshots in each pose. Update AgentOS on this machine to run it." >&2; exit 3';
/** A screenshots step's time limit, in minutes */
export const POSES_MINUTES = 10;

/** The task as the hub sends it to the machine */
export interface AgentWire {
  v: 1;
  run: string;
  idx: number;
  /** A chat started the run */
  chat: boolean;
  /** "Lint and build #4 · Fix the tests" */
  title: string;
  task: string;
}

export const AGENT_TITLE_MAX = 120;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;
const cleanTitle = (t: string) =>
  t.replace(CONTROL, "").trim().slice(0, AGENT_TITLE_MAX);

const goodIdx = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v < STEPS_MAX;

export function agentWireOf(
  step: PipelineStepDef,
  run: { id: string; idx: number; chat: boolean; title: string }
): AgentWire | null {
  if (step.agent === undefined) return null;
  return {
    v: 1,
    run: run.id,
    idx: run.idx,
    chat: run.chat,
    title: cleanTitle(run.title),
    task: step.agent,
  };
}

/** The machine's reading of the wire: every field checked again; null when anything is off */
export function cleanAgentWire(v: unknown): AgentWire | null {
  if (!isObject(v)) return null;
  for (const k of Object.keys(v))
    if (!["v", "run", "idx", "chat", "title", "task"].includes(k)) return null;
  if (v.v !== 1 || typeof v.run !== "string" || !PL_ID.test(v.run)) return null;
  if (!goodIdx(v.idx) || typeof v.chat !== "boolean") return null;
  if (typeof v.title !== "string" || v.title.length > AGENT_TITLE_MAX * 4)
    return null;
  const task = cleanTask(v.task);
  if (!task) return null;
  return {
    v: 1,
    run: v.run,
    idx: v.idx,
    chat: v.chat,
    title: cleanTitle(v.title),
    task,
  };
}

/** The prompt Claude is given: the task, and how the step works */
export function agentPrompt(w: AgentWire, from: string): string {
  return [
    `You are running one step of a pipeline from ${from}: ${w.title}.`,
    "This folder is the pipeline run's copy of the code. The steps before you worked in it, and the steps after you will see what you leave here.",
    "The project's own Claude files (.claude folders and .mcp.json) are left out of this copy; what is set up for Claude on this machine applies. Don't put them back.",
    "",
    "The task:",
    "",
    w.task,
    "",
    "While you work:",
    "- Stay in this folder. Don't install anything machine-wide without asking first.",
    "- Don't push, open pull requests, or sign and upload anything unless the task says so.",
    "- Your last message is the step's answer. Say plainly what you did and what happened, with the numbers or error text that matter.",
  ].join("\n");
}

// ---- screenshots in each pose ----

export interface PoseWire {
  v: 1;
  run: string;
  idx: number;
  chat: boolean;
  title: string;
  /** Only poses AgentOS can set */
  poses: ChatPose[];
  bundle_id?: string;
  open_url?: string;
}

/** "02-open.png": its place first, then its pose */
export const poseFileName = (pose: string, i: number) =>
  `${String(i + 1).padStart(2, "0")}-${pose}.png`;

export const POSES_DIR = ".agentos-screenshots";

/** The paths a screenshots-in-each-pose step keeps, in order */
export const poseKeepPaths = (idx: number, poses: readonly string[]) =>
  poses.map((p, i) => `${POSES_DIR}/step-${idx + 1}/${poseFileName(p, i)}`);

/** The poses a step names that AgentOS can't set; [] when it can set all of them */
export function unsettablePoses(def: PoseShotsDef): FoldPose[] {
  return posesOf(def).filter((p) => !canSetPose(p));
}

export function poseWireOf(
  step: PipelineStepDef,
  run: { id: string; idx: number; chat: boolean; title: string }
): PoseWire | null {
  const def = step.screenshots;
  if (!def) return null;
  const poses = posesOf(def);
  if (poses.length === 0 || poses.some((p) => !canSetPose(p))) return null;
  return {
    v: 1,
    run: run.id,
    idx: run.idx,
    chat: run.chat,
    title: cleanTitle(run.title),
    poses: poses as ChatPose[],
    ...(def.app ? { bundle_id: def.app } : {}),
    ...(def.scheme ? { open_url: def.scheme } : {}),
  };
}

export function cleanPoseWire(v: unknown): PoseWire | null {
  if (!isObject(v)) return null;
  const keys = [
    "v",
    "run",
    "idx",
    "chat",
    "title",
    "poses",
    "bundle_id",
    "open_url",
  ];
  for (const k of Object.keys(v)) if (!keys.includes(k)) return null;
  if (v.v !== 1 || typeof v.run !== "string" || !PL_ID.test(v.run)) return null;
  if (!goodIdx(v.idx) || typeof v.chat !== "boolean") return null;
  if (typeof v.title !== "string" || v.title.length > AGENT_TITLE_MAX * 4)
    return null;
  if (
    !Array.isArray(v.poses) ||
    v.poses.length === 0 ||
    v.poses.length > SETTABLE_POSES.length ||
    !v.poses.every((p) => (SETTABLE_POSES as readonly unknown[]).includes(p)) ||
    new Set(v.poses).size !== v.poses.length
  )
    return null;
  if (v.bundle_id !== undefined && !isBundleId(v.bundle_id)) return null;
  if (v.open_url !== undefined && !cleanOpenUrl(v.open_url)) return null;
  if (v.bundle_id !== undefined && v.open_url !== undefined) return null;
  return {
    v: 1,
    run: v.run,
    idx: v.idx,
    chat: v.chat,
    title: cleanTitle(v.title),
    poses: [...(v.poses as ChatPose[])],
    ...(v.bundle_id !== undefined ? { bundle_id: v.bundle_id as string } : {}),
    ...(v.open_url !== undefined ? { open_url: v.open_url as string } : {}),
  };
}

export const poseKeep = (w: Pick<PoseWire, "idx" | "poses">) =>
  poseKeepPaths(w.idx, w.poses);

/** The wire is that step, field for field (a machine's own project: its approved version's) */
export function samePoseStep(w: PoseWire, step: PipelineStepDef | undefined) {
  if (!step?.screenshots) return false;
  const mine = poseWireOf(step, {
    id: w.run,
    idx: w.idx,
    chat: w.chat,
    title: w.title,
  });
  return !!mine && JSON.stringify(mine) === JSON.stringify(w);
}

export const POSE_WORDS = {
  cant_set: (poses: readonly string[]) =>
    `AgentOS can't put a simulator in ${listWords(poses)} yet. It can set closed, open and book. Leave ${poses.length === 1 ? "that pose" : "those poses"} out, or use "all".`,
  old: (m: string) =>
    `Update AgentOS on ${m} to take screenshots in each pose. It updates itself within a few minutes of this server.`,
  no_pose: (device: string) =>
    `${device} has one screen, so it has no poses. Take screenshots of it with a "uses": "screenshots" step instead.`,
  no_pose_here: (device: string, m: string) =>
    `${device} can only be folded while it is open in Xcode's Device Hub on ${m}. Open it there, then run the pipeline again.`,
  owner:
    "You were using the simulator, so the screenshots stopped. Run it again when you are done.",
  other_chat: (device: string) =>
    `A chat is using ${device}. Run it again when it is done.`,
  unwatched:
    "The simulator was used for 10 minutes with nobody watching, the most AgentOS allows. Watch it, then run it again.",
  pose_failed: (pose: string) => `The simulator didn't take the ${pose} pose.`,
  shot_failed: (pose: string) =>
    `The simulator didn't give a screenshot in the ${pose} pose.`,
  not_installed: (bundle: string) =>
    `${bundle} isn't installed in this run's simulator. Install it with an install-in-simulator step first.`,
  open_failed: (what: string) => `The simulator didn't open ${what}.`,
} as const;

export const POSE_PROGRESS = {
  opening: (what: string) => `Opening ${what}`,
  pose: (n: number, of: number, pose: string) => `Pose ${n} of ${of}: ${pose}`,
  took: (n: number) =>
    `Took ${n} ${n === 1 ? "screenshot" : "screenshots"}, one per pose`,
} as const;

// ---- what a command run's row carries ----

/** A step's report: where to look ("auto": the usual places) */
export type ReportAsk = string | "auto";

export interface StepTask {
  sim?: unknown;
  agent?: AgentWire;
  poses?: PoseWire;
  report?: ReportAsk;
}

/** A command run's row's task field: "" for a plain command */
export function stepTask(t: StepTask): string {
  const out: Record<string, unknown> = {};
  if (t.sim !== undefined) out.sim = t.sim;
  if (t.agent) out.agent = t.agent;
  if (t.poses) out.poses = t.poses;
  if (t.report) out.report = t.report;
  return Object.keys(out).length ? JSON.stringify(out) : "";
}

function taskObject(
  task: string | null | undefined
): Record<string, unknown> | null {
  if (!task || !task.startsWith("{")) return null;
  try {
    const v = JSON.parse(task) as unknown;
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

export const agentOfTask = (task: string | null | undefined) => {
  const o = taskObject(task);
  return o && o.agent !== undefined ? cleanAgentWire(o.agent) : null;
};

export const posesOfTask = (task: string | null | undefined) => {
  const o = taskObject(task);
  return o && o.poses !== undefined ? cleanPoseWire(o.poses) : null;
};

/** "auto", a pattern, or null: no report asked for */
export function reportOfTask(
  task: string | null | undefined
): ReportAsk | null {
  const o = taskObject(task);
  if (!o || o.report === undefined) return null;
  if (o.report === "auto") return "auto";
  return cleanReport(o.report);
}

/** What the hub asks a step's machine to look for: its own pattern, or the usual places */
export const reportAskOf = (s: PipelineStepDef): ReportAsk | null =>
  s.run !== undefined || s.agent !== undefined ? (s.report ?? "auto") : null;
