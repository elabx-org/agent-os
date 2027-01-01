/**
 * Labs' Research (and, later, Compare): the owner asks a question and a
 * Claude chat on this server works on it by itself. A run ("ask") has one
 * or more legs; each leg is one chat, with its own agent and model, and
 * its own answer. Research uses one leg. Pure: no imports with effects.
 */

export const ASK_KINDS = ["research", "compare"] as const;
export type AskKind = (typeof ASK_KINDS)[number];

export const ASK_DEPTHS = ["quick", "thorough"] as const;
export type AskDepth = (typeof ASK_DEPTHS)[number];

export const ASK_STATES = [
  "queued",
  "running",
  "waiting",
  "done",
  "failed",
  "stopped",
] as const;
export type AskState = (typeof ASK_STATES)[number];

/** A leg goes through the same states */
export type LegState = AskState;

export const isLiveAsk = (s: AskState) =>
  s === "queued" || s === "running" || s === "waiting";

/** ask_ and 12 hex characters */
export const ASK_ID = /^ask_[0-9a-f]{12}$/;

/** The longest question */
export const QUESTION_MAX = 2000;
/** At most this many runs have a chat at once; the rest wait their turn */
export const RUNNING_MAX = 2;
/** A run still going after this is stopped */
export const TIME_LIMIT_MS = 30 * 60_000;
/** The most of a report that is read and kept */
export const REPORT_MAX = 200 * 1024;
/** The file each chat writes its report to, in its own folder */
export const REPORT_FILE = "report.md";

export interface AskLeg {
  runId: string;
  /** 0, 1, … in the run */
  n: number;
  /** "claude" for research */
  agent: string;
  /** null: the agent's default */
  model: string | null;
  sessionId: string | null;
  state: LegState;
  /** The report, once it is over */
  answer: string | null;
  /** Numbered links in the report's Sources section */
  sources: number;
  /** The permission question the chat is waiting on */
  question: string | null;
  error: string | null;
  startedAt: number | null;
  endedAt: number | null;
}

export interface AskRun {
  id: string;
  kind: AskKind;
  question: string;
  depth: AskDepth;
  state: AskState;
  error: string | null;
  /** Compare only (not used yet): the owner's pick, the order shown, when it was revealed */
  pick: number | null;
  shownOrder: string | null;
  revealedAt: number | null;
  /** The run's own folder under the AgentOS data folder */
  folder: string;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  notifiedAt: number | null;
  legs: AskLeg[];
}

/** What the owner's page asks for */
export interface NewAsk {
  kind: "research";
  question: string;
  depth: AskDepth;
}

export const ASK_WORDS = {
  ownerOnly: "Only you can start, stop or delete research, in AgentOS.",
  machine: "Research runs on this server. A linked machine can't use it.",
  question: "Type a question.",
  tooLong: `A question can be up to ${QUESTION_MAX} characters.`,
  depth: "Pick Quick or Thorough.",
  kind: "Only research can be started for now.",
  notFound: "There is no such research run.",
  stillGoing: "Stop it before you delete it.",
  notGoing: "It isn't running.",
  action: "That isn't something a research run can do.",
  outOfTime: "It ran out of time",
  startFailed: "The chat could not start",
  gone: "Its chat closed before it finished",
  restarted: "AgentOS restarted before it finished",
  stopped: "You stopped it",
  noReport: "It finished without a report.",
} as const;
