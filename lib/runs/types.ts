/**
 * Runs (Labs' Runs): one read model over what already runs. Jobs sent to
 * machines, project script runs, Workflow-tool runs and background agents
 * each map to a RunView (lib/runs/sources/*); nothing is copied or stored.
 * Pure: type imports only.
 */

import type { KeptView } from "../commands/keep";
import type { PipelineFacts } from "../pipelines/types";

export const RUN_SOURCES = [
  "job",
  "script",
  "workflow",
  "agent",
  "command",
  "pipeline",
  "plan",
  "automation",
  "research",
  "compare",
] as const;
export type RunSource = (typeof RUN_SOURCES)[number];

/** A Workflow-tool run's id in its session (Claude Code names them wf_...) */
export const WORKFLOW_RUN_ID = /^wf_[\w-]{1,64}$/;

export const RUN_STATES = [
  "queued",
  "running",
  "waiting",
  "passed",
  "failed",
  "cancelled",
] as const;
export type RunState = (typeof RUN_STATES)[number];

/** The list's segments: "running" holds queued runs too */
export type RunFilterState = "all" | "running" | "failed" | "waiting";

/** What "Open" opens */
export type RunOpen =
  | { kind: "session"; sessionId: string; machineId: string | null }
  | { kind: "project"; projectId: string }
  | { kind: "agent"; agentId: string }
  /** A coordinator's plan: its Work panel (Labs' Coordinator chats) */
  | { kind: "work"; sessionId: string };

/** An action, as the existing endpoint takes it */
export interface RunAction {
  method: "POST" | "DELETE";
  /** e.g. /api/jobs/job_abc123def456 */
  path: string;
  body?: Record<string, unknown>;
  /** Sent with the user's proof (fetchAsUser, reprove on a refusal) */
  asUser: true;
  /** true: on the hub (fetchOn(HUB_TARGET)); false: this tab's machine */
  hub: boolean;
}

/** A command run's own facts (lib/commands), for its detail */
export interface CommandFacts {
  command: string;
  exitCode: number | null;
  /** exit | timeout | cancelled | switch_off | signal | lost | error */
  endReason: string | null;
  /** One plain sentence on where it is or how it ended */
  result: string;
  log: {
    size: number;
    final: boolean;
    dropped: number;
    cutAt: number | null;
    /** Cleared to save space */
    gone: boolean;
    /** Running past the kept start: the newest output is shown apart */
    held: boolean;
  };
  limitMs: number;
  /** Whose code it got */
  codeFrom: { kind: "session" | "project"; id: string; name: string } | null;
  /** The code itself: its commit, unsaved and left-out files; null until sent */
  code: { head: string; unsaved: number; skipped: number } | null;
  /** queued | sending | running | done | failed | stopped */
  state: string;
  /** Its machine can't be reached right now */
  offline: boolean;
  /** When it ran, for its live sentence */
  startedAt: number | null;
  /** When it was asked for */
  queuedAt: number;
  /** When its code set off, and when its machine began to set it up; null: not stored */
  sentAt: number | null;
  setupAt: number | null;
  /** queue | send | setup | run: where it ended; null while going or on an older row */
  endStage: string | null;
  /** Runs ahead of it on its machine while it waits */
  ahead: number;
  /** What it was asked to keep */
  keep: string[];
  /** What it kept */
  kept: KeptView;
}

export interface RunView {
  /** 'job:<id>' | 'script:<sr_id>' | 'workflow:<sessionId>:<runId>' | 'agent:<id>' | 'command:<id>' | 'ask:<id>' */
  id: string;
  source: RunSource;
  /** The raw id in its own system */
  sourceId: string;
  title: string;
  /** One short plain line: the step or question, the command, the phase */
  detail: string | null;
  /**
   * Where it stands, in words, from the step model (lib/runs/steps.ts): the
   * list row, the page header and the chat's run card all show this
   */
  where: string;
  state: RunState;
  /** Epoch ms */
  startedAt: number;
  endedAt: number | null;
  /** Over: endedAt - startedAt; going: null (the page ticks now - startedAt) */
  durationMs: number | null;
  machine: { id: string; name: string };
  project: { id: string; name: string } | null;
  /** null: not from a chat */
  startedBy: { sessionId: string; name: string } | null;
  /**
   * A pipeline trigger started it (Labs' Pipeline triggers): "schedule",
   * "push to main abc1234", "pull request #12"
   */
  trigger?: {
    /** "you": the owner tried it by hand (an automation's Try it once) */
    kind: "schedule" | "push" | "pull_request" | "you";
    text: string;
    pr?: number;
    sha?: string;
  } | null;
  actions: {
    open: RunOpen | null;
    cancel: RunAction | null;
    again: RunAction | null;
  };
  /** Only for source "command" */
  command?: CommandFacts;
  /** Only for source "pipeline" (Labs' Pipelines) */
  pipeline?: PipelineFacts;
}

export interface RunCounts {
  all: number;
  running: number;
  failed: number;
  waiting: number;
}

export type SourceStatus = "ok" | "off" | "error";

export interface RunsResponse {
  runs: RunView[];
  /** An opaque cursor for `before` */
  next: string | null;
  /** Over the filtered set before paging, ignoring the state filter */
  counts: RunCounts;
  sources: Record<RunSource, SourceStatus>;
  /** The hub's name */
  here: string;
  /** Command runs: where the switch is on (the page offers Run a command then) */
  commands?: { targetsOn: number };
}

export interface RunQuery {
  state: RunFilterState;
  /** null: every source */
  sources: RunSource[] | null;
  project: string | null;
  machine: string | null;
  session: string | null;
  /** 1..200, 50 by default */
  limit: number;
  before: { at: number; id: string } | null;
  /** Right after an action: read the sources now, not a read kept a moment ago */
  fresh?: boolean;
}
