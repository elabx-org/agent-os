/**
 * Labs' Research and Compare models: the owner asks something and chats on
 * this server work on it by themselves. A run ("ask") has one or more
 * legs; each leg is one chat, with its own agent and model, and its own
 * answer. Research uses one leg, a comparison one per model (2 to 4).
 * Pure: no imports with effects.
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
/** The longest prompt a comparison may have */
export const COMPARE_PROMPT_MAX = 4000;
/** A comparison has this many models, at least and at most */
export const COMPARE_MIN = 2;
export const COMPARE_MAX = 4;
/** A comparison still going after this is over; its legs still going failed */
export const COMPARE_TIME_LIMIT_MS = 15 * 60_000;
/** The most of one compare answer that is kept */
export const ANSWER_MAX = 40 * 1024;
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
  /**
   * Compare only: the leg (n) the owner picked, the order the legs are
   * shown in (a JSON list of leg numbers, random), when the names were shown
   */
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

/** A model a comparison can use ("claude:sonnet", "codex", "gemini") */
export interface CompareChoice {
  id: string;
  agent: string;
  /** null: the agent's default */
  model: string | null;
  /** "Claude Sonnet", shown once the names are */
  name: string;
}

/** What the owner's page asks for */
export type NewAsk =
  | {
      kind: "research";
      question: string;
      depth: AskDepth;
    }
  | {
      kind: "compare";
      question: string;
      choices: CompareChoice[];
    };

export const ASK_WORDS = {
  ownerOnly: "Only you can start, stop or delete research, in AgentOS.",
  machine: "Research runs on this server. A linked machine can't use it.",
  question: "Type a question.",
  tooLong: `A question can be up to ${QUESTION_MAX} characters.`,
  depth: "Pick Quick or Thorough.",
  kind: "Pick Research or Compare models.",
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

export const COMPARE_WORDS = {
  ownerOnly:
    "Only you can start, stop, pick or delete a comparison, in AgentOS.",
  prompt: "Type a prompt.",
  tooLong: `A prompt can be up to ${COMPARE_PROMPT_MAX} characters.`,
  models: `Pick ${COMPARE_MIN} to ${COMPARE_MAX} models.`,
  unknownModel: "One of those models can't be used here.",
  twice: "Pick each model once.",
  notOver: "Wait until every answer is in, or stop it.",
  shown: "The names are already shown.",
  noSuchAnswer: "There is no such answer.",
  notAnswered: "That one has no answer to pick.",
  noAnswer: "It finished without an answer.",
  tooFew: "Fewer than two models answered.",
  couldNot: "It could not answer.",
  action: "That isn't something a comparison can do.",
} as const;
