/**
 * Runs from Claude Code's background agents (`claude --bg`, listed by
 * lib/claude-background.ts). One sent to the background from an AgentOS
 * session is that session, already listed as one, so it is left out. Pure.
 */

import type { BackgroundAgent } from "../../claude-background";
import { clip, projectForCwd, TITLE_MAX, type ProjectDir } from "../format";
import { agentWhere } from "../steps";
import type { RunState, RunView } from "../types";

export function agentRunState(state: string): RunState {
  switch (state) {
    case "working":
      return "running";
    case "blocked":
      return "waiting";
    case "done":
    case "completed":
    case "idle":
      return "passed";
    case "failed":
    case "error":
      return "failed";
    default:
      return "cancelled";
  }
}

export function agentToRun(
  agent: BackgroundAgent,
  projects: readonly ProjectDir[],
  hub: { id: string; name: string },
  home = ""
): RunView | null {
  if (agent.agentOsSessionId) return null;
  if (!agent.startedAt || !Number.isFinite(agent.startedAt)) return null;
  const state = agentRunState(agent.state);
  const live = state === "running" || state === "waiting";
  return {
    id: `agent:${agent.id}`,
    source: "agent",
    sourceId: agent.id,
    title: clip(agent.name || agent.id, TITLE_MAX),
    detail: null,
    where: agentWhere(state),
    state,
    startedAt: agent.startedAt,
    // The CLI doesn't say when one finished
    endedAt: null,
    durationMs: null,
    machine: hub,
    project: projectForCwd(agent.cwd, projects, home),
    startedBy: null,
    actions: {
      open: { kind: "agent", agentId: agent.id },
      // DELETE /api/background-agents/[id]: stops it, keeps its conversation.
      // That route has no user check of its own yet (as for the Background
      // agents list); the page sends the user's proof anyway
      cancel: live
        ? {
            method: "DELETE",
            path: `/api/background-agents/${encodeURIComponent(agent.id)}`,
            asUser: true,
            hub: true,
          }
        : null,
      again: null,
    },
  };
}
