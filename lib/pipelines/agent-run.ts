/**
 * A pipeline's agent step on the machine that holds the run's one copy of
 * the code. It is an ordinary command run in every way the hub sees (its
 * row, its output, its end, its kept files), but no shell runs: AgentOS
 * starts a Claude session in the copy the way a job does on this machine
 * (the project's own Claude files left out, the permission mode the owner
 * chose for jobs here, never full access), follows it until its turn is
 * over, and writes its answer as the step's output. A session that asks
 * the owner something waits for them, as a job does. Everything outside
 * comes in through AgentRunDeps, so the tests drive it. Server only.
 */

import { claudeFailure } from "../jobs/types";
import {
  AGENT_LINE,
  AGENT_WORDS,
  agentPrompt,
  type AgentWire,
} from "./extra-steps";

/** What a look at the step's Claude session finds */
export type AgentLook =
  | { kind: "working" }
  | { kind: "waiting"; question: string | null }
  | { kind: "done"; text: string }
  | { kind: "gone" };

export interface AgentRunDeps {
  /** Commands and work from the hub are allowed here (the hub's word, the agents switch) */
  allowed(): boolean;
  /** This machine's name */
  machineName(): string;
  /** The hub's name, for the prompt */
  from(): string;
  /** Takes the project's own Claude files out of the copy */
  strip(cwd: string): Promise<number>;
  /** Starts the session; answers its id */
  start(input: { cwd: string; prompt: string; title: string }): Promise<string>;
  look(session: string): Promise<AgentLook>;
  /** Ends the session (its turn is over, or the step was stopped) */
  end(session: string): Promise<void>;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  now(): number;
}

export type AgentStepResult = { ok: true } | { ok: false; error: string };

/** How often the session is looked at */
export const LOOK_MS = 3000;
/** Its turn looks over twice this far apart before it counts as finished */
export const SETTLE_MS = 3000;
/** The line the answer follows, in the step's output */
export const ANSWER_LINE = `${AGENT_LINE}${AGENT_WORDS.answered}:`;

/** Runs one agent step in this run's copy of the code at `cwd` */
export async function runAgentStep(
  input: {
    cmd: string;
    wire: AgentWire;
    cwd: string;
    say(line: string): void;
    write(text: string): void;
    signal: AbortSignal;
  },
  deps: AgentRunDeps
): Promise<AgentStepResult> {
  const { signal } = input;
  const m = deps.machineName();
  const step = (words: string) => input.say(`${AGENT_LINE}${words}`);
  if (!deps.allowed()) return { ok: false, error: AGENT_WORDS.off_here(m) };
  if (signal.aborted) return { ok: false, error: AGENT_WORDS.stopped };
  let session: string;
  try {
    await deps.strip(input.cwd);
    step(AGENT_WORDS.starting(m));
    session = await deps.start({
      cwd: input.cwd,
      prompt: agentPrompt(input.wire, deps.from()),
      title: input.wire.title,
    });
  } catch (error) {
    console.error("[pipelines] agent step", input.cmd, error);
    return { ok: false, error: AGENT_WORDS.start_failed };
  }
  step(AGENT_WORDS.working(m));
  let doneSince: number | null = null;
  let asked: string | null = null;
  try {
    for (;;) {
      if (signal.aborted) return { ok: false, error: AGENT_WORDS.stopped };
      if (!deps.allowed()) return { ok: false, error: AGENT_WORDS.off_here(m) };
      const look = await deps
        .look(session)
        .catch(() => ({ kind: "working" }) as AgentLook);
      if (look.kind === "gone") return { ok: false, error: AGENT_WORDS.gone };
      if (look.kind === "waiting") {
        doneSince = null;
        const q = (look.question ?? "It asks for permission").slice(0, 300);
        if (q !== asked) step(AGENT_WORDS.waiting(m, q));
        asked = q;
      } else if (look.kind === "working") {
        doneSince = null;
        if (asked !== null) step(AGENT_WORDS.working(m));
        asked = null;
      } else {
        const now = deps.now();
        if (doneSince === null) doneSince = now;
        else if (now - doneSince >= SETTLE_MS) {
          const said = look.text.trim();
          // Claude never got to work (no network, signed out): not an answer
          const failure = claudeFailure(said);
          if (failure) return { ok: false, error: AGENT_WORDS.claude(failure) };
          input.say(ANSWER_LINE);
          input.write(said || "It finished without a message.");
          return { ok: true };
        }
      }
      await deps.sleep(LOOK_MS, signal);
    }
  } finally {
    await deps
      .end(session)
      .catch((error) =>
        console.error("[pipelines] agent step end", input.cmd, error)
      );
  }
}

/**
 * The answer in an agent step's output: everything after AgentOS's
 * "Claude answered:" line; null when there is none (yet)
 */
export function answerOf(output: string): string | null {
  const at = output.lastIndexOf(`\n${ANSWER_LINE}\n`);
  const start =
    at >= 0
      ? at + ANSWER_LINE.length + 2
      : output.startsWith(`${ANSWER_LINE}\n`)
        ? ANSWER_LINE.length + 1
        : -1;
  if (start < 0) return null;
  const text = output.slice(start).replace(/\n+$/, "");
  return text || null;
}
