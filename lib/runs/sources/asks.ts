/**
 * Runs from Labs' Research (lib/asks, ask_runs): a question the owner
 * asked, worked on by a chat on this server. Its page's facts too: the
 * report, what the chat is asking, its chat. Pure.
 */

import { askTitle, sourcesText } from "../../asks/prompt";
import { workingText } from "../../asks/rules";
import {
  RUNNING_MAX,
  isLiveAsk,
  type AskRun,
  type AskState,
} from "../../asks/types";
import { clip, TITLE_MAX } from "../format";
import type { RunState, RunView } from "../types";

const STATE: Record<AskState, RunState> = {
  queued: "queued",
  running: "running",
  waiting: "waiting",
  done: "passed",
  failed: "failed",
  stopped: "cancelled",
};

/** A research run's own facts, for its page */
export interface ResearchFacts {
  question: string;
  depth: "quick" | "thorough";
  /** The report as written (Markdown), once it is over */
  report: string | null;
  sources: number;
  /** The permission question its chat waits on */
  asking: string | null;
  error: string | null;
  /** Its chat, while AgentOS still lists it */
  sessionId: string | null;
  /** "Working, 2 min"; "Waiting for a free place"; null once over */
  progress: string | null;
}

const sourcesOf = (run: AskRun) =>
  run.legs.reduce((n, l) => n + (l.sources || 0), 0);

function whereOf(run: AskRun): string {
  switch (run.state) {
    case "queued":
      return "Waiting for a free place";
    case "running":
      return "Working";
    case "waiting":
      return "Waiting for you";
    case "done":
      return `Finished, ${sourcesText(sourcesOf(run))}`;
    case "failed":
      return run.error || "Failed";
    case "stopped":
      return "Stopped";
  }
}

export function askToRun(
  run: AskRun,
  hub: { id: string; name: string },
  exists: (sessionId: string) => boolean
): RunView {
  const state = STATE[run.state];
  const live = isLiveAsk(run.state);
  const startedAt = run.startedAt ?? run.createdAt;
  const endedAt = live ? null : (run.endedAt ?? null);
  const asking = run.legs.find((l) => l.state === "waiting")?.question ?? null;
  const session = run.legs.find((l) => l.sessionId)?.sessionId ?? null;
  return {
    id: `ask:${run.id}`,
    source: "research",
    sourceId: run.id,
    title: clip(askTitle(run.question), TITLE_MAX),
    detail:
      run.state === "waiting"
        ? asking
          ? `It is asking: ${asking}`
          : "It is asking you something"
        : run.state === "failed"
          ? run.error
          : null,
    where: whereOf(run),
    state,
    startedAt,
    endedAt,
    durationMs: endedAt !== null ? Math.max(0, endedAt - startedAt) : null,
    machine: hub,
    project: null,
    startedBy: null,
    actions: {
      open:
        session && exists(session)
          ? { kind: "session", sessionId: session, machineId: null }
          : null,
      // POST /api/asks/[id] {action: "stop"}: the owner's alone
      cancel: live
        ? {
            method: "POST",
            path: `/api/asks/${run.id}`,
            body: { action: "stop" },
            asUser: true,
            hub: true,
          }
        : null,
      again: null,
    },
  };
}

export function researchFacts(
  run: AskRun,
  exists: (sessionId: string) => boolean,
  now: number
): ResearchFacts {
  const leg = run.legs[0] ?? null;
  const session = leg?.sessionId ?? null;
  return {
    question: run.question,
    depth: run.depth,
    report: leg?.answer ?? null,
    sources: sourcesOf(run),
    asking: run.state === "waiting" ? (leg?.question ?? null) : null,
    error: run.error,
    sessionId: session && exists(session) ? session : null,
    progress:
      run.state === "queued"
        ? `Waiting for a free place. At most ${RUNNING_MAX} run at once.`
        : run.state === "running" || run.state === "waiting"
          ? workingText(now - (run.startedAt ?? run.createdAt))
          : null,
  };
}
