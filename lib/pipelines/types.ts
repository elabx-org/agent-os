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

/** Step kinds that arrive with the live simulator: valid, never run */
export const RESERVED = ["install-in-simulator", "screenshots"] as const;
export type ReservedKind = (typeof RESERVED)[number];
export type StepKind = "command" | ReservedKind;

export const isReserved = (v: unknown): v is ReservedKind =>
  RESERVED.includes(v as ReservedKind);

/** A reserved step's words */
export const RESERVED_NAMES: Record<ReservedKind, string> = {
  "install-in-simulator": "Install in simulator",
  screenshots: "Screenshots",
};

/** One step as the file holds it */
export interface PipelineStepDef {
  name: string;
  /** A command step's command */
  run?: string;
  /** A reserved step's kind */
  uses?: ReservedKind;
  /** Its time limit; 30 when left out */
  minutes?: number;
  /** A failure (an exit or the time limit) doesn't stop the pipeline */
  keepGoing?: boolean;
  /** Files to keep when it ends, as paths inside the code */
  keep?: string[];
}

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
  state: StepState;
  /** Its command run's id (cmd_…) once it started */
  commandRun: string | null;
  /** One plain line */
  line: string | null;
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
}

/** The run page's pipeline part (RunPageData.pipeline) */
export interface PipelinePage {
  facts: PipelineFacts;
  definition: PipelineDef;
  /** The exact bytes it ran from */
  text: string;
  /** Each started command step's own page, by step id (s0, s1, …) */
  stepPages: Record<string, RunPageData>;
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
  neither: 'A step needs a command ("run").',
  uses_unknown: 'A reserved step "uses" install-in-simulator or screenshots.',
  reserved_extra:
    "A step that arrives with the simulator has no time limit, keep going or files to keep.",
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
} as const;

/** A step's outcome, for the runner (lib/pipelines/rules.ts nextMove) */
export type Outcome =
  | { at: "reserved" }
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
}

export type StepRowState =
  | "waiting"
  | "started"
  | "refused"
  | "not_run"
  | "reserved";

/** A pipeline_steps row */
export interface PipelineStepRow {
  run_id: string;
  idx: number;
  cmd_id: string | null;
  state: StepRowState;
  error: string | null;
  started_at: number | null;
  ended_at: number | null;
}
