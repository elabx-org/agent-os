/**
 * Runs from Labs' Research and Compare models (lib/asks, ask_runs): a
 * question the owner asked, worked on by a chat on this server, or a
 * prompt several models answered. Its page's facts too: the report, what
 * the chat is asking, its chat; a comparison's answers. A comparison's run
 * is made from its blinded view alone (lib/asks/compare.ts compareView),
 * so it can't carry more than that does. Pure.
 */

import { answersText, type CompareView } from "../../asks/compare";
import { askTitle, compareTitle, sourcesText } from "../../asks/prompt";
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

function compareWhere(view: CompareView): string {
  const answered = view.answers.filter((a) => a.state === "done").length;
  switch (view.state) {
    case "queued":
      return "Waiting for a free place";
    case "running":
      return "Working";
    case "waiting":
      return "Waiting for you";
    case "done":
      return view.revealed ? answersText(answered) : "Pick one";
    case "failed":
      return view.error || "Failed";
    case "stopped":
      return "Stopped";
  }
}

/** A comparison's run, from its blinded view */
export function compareToRun(
  view: CompareView,
  hub: { id: string; name: string }
): RunView {
  const live = isLiveAsk(view.state);
  const startedAt = view.startedAt ?? view.createdAt;
  const endedAt = live ? null : (view.endedAt ?? null);
  const asking = view.answers.find((a) => a.state === "waiting");
  const answered = view.answers.filter((a) => a.state === "done").length;
  // Its chat only once the names are shown: the pick's, else the first's
  const chat = view.revealed
    ? ((view.picked !== null ? view.answers[view.picked]?.sessionId : null) ??
      view.answers.find((a) => a.sessionId)?.sessionId ??
      null)
    : null;
  return {
    id: `ask:${view.id}`,
    source: "compare",
    sourceId: view.id,
    title: clip(compareTitle(view.question), TITLE_MAX),
    detail:
      view.state === "waiting"
        ? asking?.asking
          ? `Answer ${asking.letter} is asking: ${asking.asking}`
          : "One of them is asking you something"
        : view.state === "done" && !view.revealed
          ? `${answersText(answered)}, names hidden`
          : view.state === "failed"
            ? view.error
            : null,
    where: compareWhere(view),
    state: STATE[view.state],
    startedAt,
    endedAt,
    durationMs: endedAt !== null ? Math.max(0, endedAt - startedAt) : null,
    machine: hub,
    project: null,
    startedBy: null,
    actions: {
      open: chat ? { kind: "session", sessionId: chat, machineId: null } : null,
      cancel: live
        ? {
            method: "POST",
            path: `/api/asks/${view.id}`,
            body: { action: "stop" },
            asUser: true,
            hub: true,
          }
        : null,
      again: null,
    },
  };
}
