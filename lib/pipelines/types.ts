/**
 * Saved pipelines (Labs' Pipelines, needs Runs): named, ordered steps kept
 * as one small JSON file per pipeline in a project's own folder
 * (.agent-os/pipelines/<slug>.json), run one after another on one machine.
 * Each command step is one ordinary command run (lib/commands), so every
 * command-run guard applies to every step. A version is the sha256 of the
 * file's exact bytes; the owner's approval of a version is kept in the
 * hub's database, never in the project. Client-safe: limits, words and
 * shapes the server, the page and the tests share. Type imports only.
 */

import type { CodeFrom } from "../commands/types";
import type { JobCode } from "../jobs/types";
import type { EarlierRun } from "../runs/history";
import type { RunPageData } from "../runs/page";
import type { StepState } from "../runs/steps";
import type { RunState } from "../runs/types";

/** Where a project keeps its pipelines, inside its code folder */
export const PIPELINE_DIR = ".agent-os/pipelines";
/** One pipeline file's bytes at most */
export const FILE_MAX = 16384;
/** Pipelines one project shows at most */
export const PIPELINES_MAX = 20;
/** Folder entries looked at at most */
export const DIR_SCAN_MAX = 200;
export const STEPS_MAX = 20;
export const NAME_MAX = 80;
export const STEP_NAME_MAX = 60;
export const MACHINE_MAX = 80;
/** A step's time limit, in minutes */
export const MINUTES_MIN = 1;
export const MINUTES_DEFAULT = 30;
export const MINUTES_MAX = 180;
/** A file's name without ".json": 1 to 48 lowercase letters, digits and dashes */
export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
export const SLUG_MAX = 48;
/** A pipeline run's id */
export const PL_ID = /^pl_[0-9a-f]{12}$/;
/** Live pipeline runs one chat may have */
export const LIVE_PER_CHAT = 3;
/** Live pipeline runs in all */
export const LIVE_MAX = 20;
/** A step starts only this soon after the one before it ended */
export const STALE_MS = 600_000;
export const TICK_MS = 1500;
export const DIFF_LINES_MAX = 400;
/** Empty lines in a row a step's command may have (none at its ends) */
export const COMMAND_BLANK_LINES_MAX = 2;
/** Spaces or tabs in a row a step's command may have */
export const COMMAND_SPACES_MAX = 40;
/** A request body at most */
export const BODY_MAX = 65536;
/** The newest approvals kept per pipeline */
export const APPROVALS_KEPT = 20;
/** The newest chat writes kept per chat */
export const WRITES_KEPT = 50;
/** The newest ended runs kept per pipeline */
export const RUNS_KEPT = 500;

/**
 * The simulator steps ("uses"): installing the run's own build in a
 * temporary simulator, and taking screenshots of it (lib/pipelines/sim-steps.ts).
 * A step that names only its kind, with none of its fields (a file written
 * before these steps ran), stays valid and runs nothing
 */
export const RESERVED = ["install-in-simulator", "screenshots"] as const;
export type ReservedKind = (typeof RESERVED)[number];
/**
 * The steps that are neither a command nor a simulator "uses" step
 * (lib/pipelines/extra-steps.ts): a task for Claude ("agent"), a question
 * for the owner ("approve"), and a picture in each fold pose ("screenshots")
 */
export type ExtraKind = "agent" | "approve" | "poses";
export type StepKind = "command" | ReservedKind | ExtraKind;

export const isReserved = (v: unknown): v is ReservedKind =>
  RESERVED.includes(v as ReservedKind);

/** A simulator step's words */
export const RESERVED_NAMES: Record<ReservedKind, string> = {
  "install-in-simulator": "Install in simulator",
  screenshots: "Screenshots",
};

/** One screenshot of a screenshots step */
export interface ShotDef {
  /** Its name; the PNG is named from it */
  name: string;
  /** Seconds to wait before it is taken; 2 when left out */
  wait_seconds?: number;
  /** A link opened in the simulator first: http, https or the app's own scheme */
  open_url?: string;
  /**
   * How the simulator is held for it: turned through Xcode's devicectl
   * first. Left out, it stays as it is
   */
  orientation?: ShotOrientation;
}

/** How a screenshots step's simulator is held for one shot */
export const SHOT_ORIENTATIONS = [
  "portrait",
  "landscape-left",
  "landscape-right",
] as const;
export type ShotOrientation = (typeof SHOT_ORIENTATIONS)[number];

/** A foldable's poses a screenshots step names */
export const FOLD_POSES = [
  "closed",
  "open",
  "tabletop",
  "book",
  "tent",
] as const;
export type FoldPose = (typeof FOLD_POSES)[number];

/** A screenshots step: one picture in each pose of the run's simulator */
export interface PoseShotsDef {
  /** An installed app's bundle id, opened first */
  app?: string;
  /** A link in the app's own scheme (or http/https), opened first */
  scheme?: string;
  /** The poses, in order, or "all" */
  poses: FoldPose[] | "all";
}

/** One step as the file holds it */
export interface PipelineStepDef {
  name: string;
  /** A command step's command */
  run?: string;
  /** A simulator step's kind */
  uses?: ReservedKind;
  /** Its time limit; 30 when left out */
  minutes?: number;
  /** A failure (an exit or the time limit) doesn't stop the pipeline */
  keepGoing?: boolean;
  /** Files to keep when it ends, as paths inside the code */
  keep?: string[];
  /** install-in-simulator: the built .app, as a path inside the code */
  app?: string;
  /** install-in-simulator: a simulator device type's name ("iPhone Duo") */
  device?: string;
  /** install-in-simulator: the app's bundle id; read from its Info.plist when left out */
  bundle_id?: string;
  /** screenshots: 1 to 10 */
  shots?: ShotDef[];
  /** An agent step: the task Claude is given on the pipeline's machine */
  agent?: string;
  /** An approve step: the question the owner answers on the run page */
  approve?: string;
  /** An approve step: hours to wait for an answer; 24 when left out */
  hours?: number;
  /** A screenshots step in each fold pose */
  screenshots?: PoseShotsDef;
  /** A command or agent step: where its JUnit XML report is (a path or a glob) */
  report?: string;
}

/** The extra steps' limits */
export const AGENT_TASK_MAX = 4000;
export const QUESTION_MAX = 300;
export const HOURS_DEFAULT = 24;
export const HOURS_MAX = 168;
export const REPORT_MAX = 200;

/** Simulator steps' limits */
export const SHOTS_MAX = 10;
export const SHOT_NAME_MAX = 40;
export const SHOT_WAIT_DEFAULT = 2;
export const SHOT_WAIT_MAX = 30;
export const OPEN_URL_MAX = 500;
export const DEVICE_NAME_MAX = 60;
export const APP_PATH_MAX = 300;

export interface PipelineDef {
  version: 1;
  name: string;
  /** A machine's name; left out: where the project is (this server) */
  machine?: string;
  steps: PipelineStepDef[];
}

export type PipelineField =
  | "name"
  | "machine"
  | "steps"
  | "file"
  | "version"
  | `steps.${number}.${string}`;

export type ParseResult =
  | { ok: true; def: PipelineDef }
  | { ok: false; error: string; field: PipelineField };

/**
 * approved: the owner approved these bytes. changed: they approved an
 * earlier version. chat: a chat saved these bytes through AgentOS. new:
 * none of these
 */
export type ApprovalState = "approved" | "changed" | "chat" | "new";

/** Why a run was allowed to start */
export type AllowedBy = "approved" | "confirmed" | "own";

/** A chat may start it: an approved version, or one it saved itself */
export type MayStart = "approved" | "own" | null;

export interface PipelineListItem {
  /** The slug: the file is .agent-os/pipelines/<file>.json */
  file: string;
  /** null when the file can't be read */
  name: string | null;
  machine: {
    /** The machine's name as the file says it, or this server's */
    name: string;
    /** "hub", a machine's m_ id, or null when no machine has that name */
    id: string | null;
    /** Why it can't run there now (the command-run words); null when it can */
    why: string | null;
    /** How its steps would share the code there: one copy, or a fresh one each (an older machine) */
    copy?: SpaceMode;
  };
  steps: PipelineStepDef[] | null;
  /** The first 8 hex of the hash */
  version: string;
  /** sha256 hex of the file's exact bytes */
  hash: string;
  approval: ApprovalState;
  /** The newest chat that saved these bytes */
  savedBy: { sessionId: string; name: string } | null;
  /** Why the file can't be used; null when it can */
  error: string | null;
  size: number;
  /** Its newest run */
  last: { runId: string; number: number; state: RunState; at: number } | null;
  /** A linked machine's own project only: the machine its file names, if any */
  named?: string | null;
  /** A chat's list only: whether that chat may start this version */
  mayStart?: MayStart;
  /** A chat's list only: why it can't, in words */
  why?: string | null;
}

export interface PipelineList {
  project: { id: string; name: string };
  /** ok: read; missing: the folder isn't on this server; refused: it can't hold pipelines */
  folder: "ok" | "missing" | "refused";
  pipelines: PipelineListItem[];
  /** More files than PIPELINES_MAX */
  more: boolean;
}

export interface DiffLine {
  /** "~": a note in place of lines left out ("… 40 unchanged lines") */
  kind: " " | "+" | "-" | "~";
  text: string;
}

export interface PipelineFull {
  item: PipelineListItem;
  /** The file's text as it is now ("" when unreadable as text) */
  text: string;
  /** The newest approved version's text; null when none */
  approvedText: string | null;
  /** From the newest approved version to this one, when "changed" */
  diff: DiffLine[] | null;
  earlier: EarlierRun[];
}

/** A pipeline run's step as the page shows it */
export interface PipelineStepFacts {
  name: string;
  kind: StepKind;
  /** A simulator step: what it does, in words ("Takes 3 screenshots: …") */
  about?: string | null;
  state: StepState;
  /** Its command run's id (cmd_…) once it started */
  commandRun: string | null;
  /** One plain line */
  line: string | null;
  /** A step kept from an earlier run ("run again from"): that run's number */
  carriedFrom: number | null;
  /** The going step's progress (the owner's page only); null otherwise */
  progress: StepProgress | null;
  /** It uses the run's simulator (install-in-simulator, screenshots, poses) */
  usesSimulator?: boolean;
  /** An agent step: the task it gives Claude */
  task?: string | null;
  /** An approve step: its question, and until when it waits for an answer */
  question?: string | null;
  asking?: { until: number } | null;
  /** A step that left a test report: its counts and failed tests */
  tests?: TestSummary | null;
}

/** A JUnit report as the run page shows it (lib/pipelines/junit.ts) */
export interface TestSummary {
  passed: number;
  failed: number;
  skipped: number;
  /** All the tests' time, in ms; null when the report says none */
  ms: number | null;
  /** The failed tests first (with their messages), at most TESTS_SHOWN */
  failures: TestCase[];
  /** The slowest of the rest, at most a few */
  slowest: TestCase[];
  /** Which file(s) it came from, as paths inside the code */
  files: string[];
  /** Cut short: more tests than were read */
  partial: boolean;
}

export interface TestCase {
  name: string;
  suite: string | null;
  ms: number | null;
  message: string | null;
}

/** A pipeline run's own facts (RunView.pipeline) */
export interface PipelineFacts {
  file: string;
  number: number;
  version: string;
  hash: string;
  allowedBy: AllowedBy;
  steps: PipelineStepFacts[];
  /** The index of the step it failed at */
  failedStep: number | null;
  /** The code the newest started step got */
  code: JobCode | null;
  codeFrom: CodeFrom;
  /** "Run again" of this run, when it was one */
  againOf: string | null;
  /** shared: one copy of the code for all its steps; fresh: one per step (an older machine) */
  space: SpaceMode;
  /** A project that lives only on a linked machine */
  home: { machineId: string; machineName: string } | null;
  /** The step a "run again from" run started at */
  fromStep: number | null;
  /** It can run again from this step, in its kept copy, until `until` */
  againFrom: { index: number; name: string; until: number } | null;
  /** Over, shared, and its kept copy is gone (or was taken) */
  copyGone: boolean;
}

/** The run page's pipeline part (RunPageData.pipeline) */
export interface PipelinePage {
  facts: PipelineFacts;
  definition: PipelineDef;
  /** The exact bytes it ran from */
  text: string;
  /** Each started command step's own page, by step id (s0, s1, …) */
  stepPages: Record<string, RunPageData>;
  /** Each agent step's answer, by step id, once Claude answered */
  answers?: Record<string, string>;
}

/** Every plain sentence the server says */
export const PIPELINE_REFUSALS = {
  not_object: "A pipeline file holds one JSON object.",
  bad_json: "This file isn't valid JSON.",
  too_big: `A pipeline file is at most ${FILE_MAX / 1024} KB.`,
  unknown_key: (key: string) => `"${key}" isn't something a pipeline holds.`,
  unknown_step_key: (key: string) => `"${key}" isn't something a step holds.`,
  version: 'A pipeline file needs "version": 1.',
  name_missing: "A pipeline needs a name.",
  name_long: `A name is at most ${NAME_MAX} characters.`,
  name_chars:
    "A name starts with a letter or a digit and holds letters, digits, spaces and . , - _ : ( ) + & ' / #.",
  name_spaces: "A name has no spaces at its ends and no double spaces.",
  name_blank: "A name can't hold letters that draw as blank space.",
  machine_long: `A machine's name is at most ${MACHINE_MAX} characters.`,
  machine_chars: "That machine name has characters a name can't hold.",
  steps_missing: "A pipeline needs at least one step.",
  steps_many: `A pipeline holds at most ${STEPS_MAX} steps.`,
  step_object: "Each step is an object with a name.",
  step_name_long: `A step's name is at most ${STEP_NAME_MAX} characters.`,
  run_or_uses:
    'A step has a command ("run") or a reserved kind ("uses"), not both.',
  one_kind:
    'A step does one thing: a command ("run"), a task for Claude ("agent"), a question for you ("approve"), screenshots in each pose ("screenshots") or a simulator step ("uses").',
  // ---- agent, approve and pose screenshots steps ----
  extra_key: (key: string, kind: string) =>
    `"${key}" isn't something ${kind} holds.`,
  agent_text: `An agent step's task ("agent") is 1 to ${AGENT_TASK_MAX} characters of plain text.`,
  approve_text: `An approve step's question ("approve") is 1 to ${QUESTION_MAX} characters on one line.`,
  hours: `"hours" is a whole number of hours from 1 to ${HOURS_MAX}.`,
  poses_object:
    '"screenshots" is an object with "poses": a list of poses (closed, open, tabletop, book, tent) or "all".',
  poses_list:
    '"poses" is "all" or a list of closed, open, tabletop, book and tent, each once.',
  poses_app: '"app" is an app\'s bundle id, such as com.example.App.',
  poses_scheme: `"scheme" is a link to open first, in the app's own scheme (such as myapp://home) or http or https, at most ${OPEN_URL_MAX} characters.`,
  poses_both:
    'A screenshots step opens an app ("app") or a link ("scheme"), not both.',
  report: `"report" is where a test report is: a path or a pattern inside the code such as test-results/**/*.xml, at most ${REPORT_MAX} characters.`,
  neither: 'A step needs a command ("run").',
  uses_unknown: 'A reserved step "uses" install-in-simulator or screenshots.',
  reserved_extra:
    "A simulator step has no time limit, keep going or files to keep.",
  // ---- the simulator steps ----
  sim_key: (key: string, kind: string) =>
    `"${key}" isn't something a ${kind} step holds.`,
  app_missing:
    'An install-in-simulator step needs "app": the built .app, as a path inside the code, such as build/App.app.',
  app_path:
    '"app" is a path inside the code that ends in .app, such as build/App.app.',
  device_missing:
    'An install-in-simulator step needs "device": a simulator device type, such as iPhone Air.',
  device_name: `"device" is a simulator device type's name, at most ${DEVICE_NAME_MAX} letters, digits, spaces and ( ) . , - +.`,
  bundle_id: '"bundle_id" is an app\'s bundle id, such as com.example.App.',
  shots_missing: `A screenshots step needs "shots": 1 to ${SHOTS_MAX} screenshots, each with a name.`,
  shot_object: 'Each screenshot is an object with a "name".',
  shot_key: (key: string) => `"${key}" isn't something a screenshot holds.`,
  shot_name: `A screenshot's name is 1 to ${SHOT_NAME_MAX} letters, digits, spaces and . , - _ ( ).`,
  shot_names: "Two screenshots can't have the same name.",
  shot_wait: `"wait_seconds" is a whole number of seconds from 0 to ${SHOT_WAIT_MAX}.`,
  shot_orientation:
    '"orientation" is portrait, landscape-left or landscape-right.',
  open_url: `"open_url" is an http or https link, or a link in the app's own scheme (such as myapp://settings), at most ${OPEN_URL_MAX} characters.`,
  minutes: `A time limit is a whole number of minutes from ${MINUTES_MIN} to ${MINUTES_MAX}.`,
  keep_going: '"keepGoing" is true or false.',
  command_blank:
    "A command can't hold characters that draw as blank space, other than ordinary spaces, tabs and new lines.",
  command_edges: "A command can't start or end with an empty line.",
  command_blank_lines: `A command can't have more than ${COMMAND_BLANK_LINES_MAX} empty lines in a row.`,
  command_spaces: `A command can't have more than ${COMMAND_SPACES_MAX} spaces in a row.`,
  no_commands: "This pipeline has no command steps yet.",
  unreadable: "This file can't be read.",
  write_failed: "The file couldn't be saved.",
  folder_refused: "This folder can't hold pipelines.",
  folder_missing: "This project's folder isn't on this server.",
  no_project: "No such project",
  no_pipeline: "No such pipeline",
  no_run: "No such run",
  not_in_project: "This chat isn't in a project, so it can't use pipelines.",
  project_full: `A project holds at most ${PIPELINES_MAX} pipelines.`,
  changed: "This pipeline changed since you opened it. Look at it again.",
  taken: "A pipeline with that file name is already there.",
  no_machine: (name: string) =>
    `No machine called ${name} is linked to this server.`,
  not_approved: (name: string) =>
    `The user hasn't approved this version of ${name}. Ask them to run it once from Runs, or save it with save_pipeline from this chat.`,
  chat_live: `This chat already has ${LIVE_PER_CHAT} pipelines running.`,
  all_live: `${LIVE_MAX} pipelines are running already. Wait for one to end.`,
  other_chat: "That run belongs to another chat.",
  bad_file:
    "A pipeline's file name is 1 to 48 lowercase letters, digits and dashes.",
  which: "Which pipeline?",
  // ---- the second slice ----
  again_from_state: "Only a failed or stopped run can run again from a step.",
  again_from_step: "It can run again only from the step it stopped at.",
  copy_gone: (n: number) =>
    `The copy of the code that run #${n} left behind is gone, so it can run again only from the start.`,
  copy_taken: (n: number) =>
    `Another run already took the copy of the code that run #${n} left behind.`,
  copy_fresh:
    "Each step of this run had its own copy of the code, so it can run again only from the start.",
  home_machine: (x: string, m: string) =>
    `This pipeline says it runs on ${x}, but its project is on ${m}. Remove its machine, or set it to ${m}.`,
  home_old: (m: string) =>
    `Update AgentOS on ${m} to run its projects' pipelines.`,
  space_old: (m: string) =>
    `${m} no longer runs an AgentOS that can share one copy of the code between steps. Update it, then run this again.`,
  which_project: "Which project?",
  copy_using: "Using this run's copy of the code",
  restarted: "AgentOS restarted while it was being set up. Run it again.",
  space_there: "This run's copy of the code is already there.",
  space_full:
    "This machine already holds 8 pipeline copies of code. Wait for one to end.",
  space_gone: "This run's copy of the code is gone.",
  space_busy: "Another step of this run is still going.",
  adopt_gone:
    "That copy of the code is gone, so it can't run again from a step.",
  home_off: "Pipelines are off on this machine.",
  home_project: "That project isn't on this machine.",
  home_unapproved: "This version isn't approved on this machine.",
  home_mismatch: "Its step doesn't match the approved version.",
  couldnt_start: "It couldn't start.",
  // ---- the second slice, after review ----
  step_ending: "Its stopped step is still ending. Try again in a moment.",
  // A machine's own refusal, said on this server's page with its name
  home_off_at: (m: string) =>
    `Pipelines are off on ${m}. Switch to ${m}, then turn on Runs and Pipelines in Settings, Labs.`,
  home_project_at: (m: string) => `That project isn't on ${m} any more.`,
  home_unapproved_at: (m: string) =>
    `This version isn't approved on ${m}. Open the pipeline to approve it, then run it again.`,
  home_mismatch_at: (m: string) =>
    `This step doesn't match the version approved on ${m}. Open the pipeline to approve it again.`,
  unreachable: (m: string) => `Couldn't reach ${m}. Run it again.`,
} as const;

/** A step's outcome, for the runner (lib/pipelines/rules.ts nextMove) */
export type Outcome =
  | { at: "reserved" }
  | { at: "carried" }
  | { at: "pending" }
  | { at: "going" }
  | { at: "passed" }
  | {
      at: "failed";
      reason: "exit" | "timeout" | "signal" | "lost" | "error" | "refused";
    }
  | { at: "stopped"; reason: "cancelled" | "switch_off" | "runs_off" };

export type FinishReason =
  | "passed"
  | "step_failed"
  | "cancelled"
  | "switch_off"
  | "runs_off"
  | "pipelines_off"
  | "lost"
  | "error";

export type StopReason = "cancelled" | "pipelines_off" | "runs_off";

/** What the runner does next */
export type Move =
  | { kind: "wait" }
  | { kind: "start"; index: number }
  | { kind: "stop"; index: number | null; reason: StopReason }
  | {
      kind: "finish";
      state: "passed" | "failed" | "cancelled";
      endReason: FinishReason;
      failedAt: number | null;
    };

/** A pipeline_runs row */
export interface PipelineRunRow {
  id: string;
  project_id: string;
  file: string;
  number: number;
  name: string;
  hash: string;
  text: string;
  machine_id: string;
  code_from: string;
  via: "chat" | "user" | "again";
  origin_session: string | null;
  origin_name: string | null;
  allowed_by: AllowedBy;
  state: "running" | "passed" | "failed" | "cancelled";
  end_reason: FinishReason | null;
  error: string | null;
  failed_step: number | null;
  created_at: number;
  ended_at: number | null;
  again_of: string | null;
  /** Migration 81; null on older rows (a null behaves as before) */
  /** A machine project's machine (m_…); null: a project on the hub */
  home?: string | null;
  /** A machine project's name as the owner's page sent it */
  project_name?: string | null;
  space?: SpaceMode | null;
  from_step?: number | null;
  /** The holder said its kept copy is there until then; 0: gone; null: not told */
  space_until?: number | null;
  /** 1: the holder was told how it ended */
  space_told?: number | null;
  /** The run that took its kept copy */
  space_taken?: string | null;
  /** Migration 96: what started a triggered run (JSON TriggerSource); null: not a trigger */
  source?: string | null;
  trigger_id?: string | null;
  /** 1: its end was counted towards its trigger's failures */
  trigger_counted?: number | null;
}

export type StepRowState =
  | "waiting"
  | "started"
  | "refused"
  | "not_run"
  | "reserved"
  | "carried"
  /** An approve step waiting for the owner's answer */
  | "asking"
  /** An approve step the owner approved */
  | "answered";

/** A pipeline_steps row */
export interface PipelineStepRow {
  run_id: string;
  idx: number;
  cmd_id: string | null;
  state: StepRowState;
  error: string | null;
  started_at: number | null;
  ended_at: number | null;
  /** Migration 81: its name when the run was made */
  name?: string | null;
  /** A carried step: the earlier run's command run for it */
  carried_cmd?: string | null;
}

// ---- the second slice: one copy of the code per run, run again from a
// step, a machine's own projects, and a going step's progress ----

/** A failed or stopped run's copy of the code stays this long */
export const KEEP_FOR_AGAIN_MS = 24 * 60 * 60 * 1000;
/** Kept copies one machine holds at most */
export const SPACES_KEPT_MAX = 3;
/** One kept copy at most, in bytes */
export const SPACE_KEPT_ITEM_MAX = 10 * 1024 ** 3;
/** All kept copies on one machine at most, in bytes */
export const SPACES_KEPT_BYTES = 20 * 1024 ** 3;
/** Copies being made or in use on one machine at once */
export const SPACES_OPEN_MAX = 8;
/** In use, with no step going this long: its run's end was never told */
export const SPACE_IDLE_MS = 30 * 60_000;
/** Being made this long with no step going: it never will be */
export const SPACE_MAKING_MS = 30 * 60_000;
/** A gone copy's record is forgotten this long after its end */
export const SPACE_ROW_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** The machine relay's answer version (POST /api/runs/pipelines) */
export const PIPELINES_V = 1;
/** A machine project's name, as stored and drawn */
export const PROJECT_NAME_MAX = 80;
/** Projects one machine lists at most */
export const MACHINE_PROJECTS_MAX = 200;
/** A machine's answer, read at most */
export const MACHINE_ANSWER_MAX = 512 * 1024;
/** A going step's log: read per round at most, and its newest bytes looked at */
export const PROGRESS_READ_MAX = 256 * 1024;
export const PROGRESS_TAIL = 16 * 1024;
export const PROGRESS_LINES = 64;
export const PROGRESS_LINE_MAX = 500;
export const PROGRESS_WORDS_MAX = 120;
export const PROGRESS_CARRY_MAX = 4096;
/** The capability word a machine names (lib/link/protocol.ts CAP_PIPELINES) */
export const SPACE_CAP = "pipe1";
/** A linked machine's id */
export const MACHINE_ID = /^m_[0-9a-f]{12}$/;
/** A project id, on the hub or a machine */
export const PROJECT_ID = /^[\w-]{1,100}$/;

/** shared: the steps share one copy; fresh: each its own (main's way, an older machine) */
export type SpaceMode = "shared" | "fresh";
/** make: the first step makes the copy; use: a later one; adopt: the first of a "run again from" */
export type SpaceStepMode = "make" | "use" | "adopt";

/** What a copy belongs to: no other pipeline, version or project can use it */
export interface SpaceKey {
  project: string;
  file: string;
  hash: string;
}

/** The hub's runner to createCommand only (no route builds one) */
export interface SpaceAsk {
  run: string;
  idx: number;
  mode: SpaceStepMode;
  /** adopt: the earlier run whose kept copy it takes */
  from: string | null;
  key: SpaceKey;
  /** A machine project: its code is that machine's own folder */
  home: false | { projectName: string };
}

/** The prepare body's space part, hub to machine (lib/pipelines/space-wire.ts) */
export interface SpaceWire {
  v: 1;
  id: string;
  mode: SpaceStepMode;
  from?: string;
  key: SpaceKey;
  idx: number;
  home?: true;
}

/** A holder's answer about a copy */
export interface SpaceAnswer {
  v: 1;
  state: "live" | "kept" | "gone" | "none";
  until: number | null;
}

/** The going step, in everyday words (the owner's page only) */
export interface StepProgress {
  /** What the log says it is doing; null: nothing read reliably */
  doing: string | null;
  /** When its command started */
  since: number | null;
  /** The median of the newest passed runs of this step here; null under 3 */
  usualMs: number | null;
  /** Its machine's name */
  machine: string;
  /** The next step's name; null: it is the last */
  next: string | null;
}
