/**
 * Where a pipeline's agent step runs inside the command runner
 * (lib/commands/runner.ts): as a step AgentOS does itself
 * (lib/pipelines/sim-exec.ts startOwnStep), with this machine's real
 * session machinery, the same a job uses (lib/jobs/runner.ts): its own
 * session started through this server's API in the run's copy, the
 * permission mode the owner chose for jobs here, the job's mark on it (so
 * it can't send jobs or run commands of its own), and its end. Server only.
 */

import type { JobRow } from "../jobs/store";
import { runAgentStep, type AgentRunDeps } from "./agent-run";
import { endSession, lookAtSession, startMarkedClaude } from "./agent-session";
import type { AgentWire } from "./extra-steps";
import { abortableSleep } from "./sim-run";
import { startOwnStep } from "./sim-exec";

async function realAgentDeps(wire: AgentWire): Promise<AgentRunDeps> {
  const [machine, peer, runner, settings] = await Promise.all([
    import("../link/machine"),
    import("../backup/peer"),
    import("../jobs/runner"),
    import("../jobs/settings"),
  ]);
  return {
    allowed: () => machine.hubCommands() && machine.hubAgents() === true,
    machineName: () => peer.here().name,
    from: () => "its server",
    strip: (cwd) => runner.stripAgentConfig(cwd),
    // What the owner chose for jobs on this machine, never full access; the
    // copy's own Claude files were taken out, so its trust question is answered
    start: ({ cwd, prompt, title }) =>
      startMarkedClaude({
        name: `Pipeline: ${title}`,
        cwd,
        prompt,
        permissionMode: settings.jobMode(),
        job: { id: wire.run, title: wire.title },
      }),
    look: lookAtSession,
    end: endSession,
    sleep: abortableSleep,
    now: () => Date.now(),
  };
}

/** Starts an agent step of a command run here, in its run's copy of the code */
export async function startAgentStep(
  row: Pick<JobRow, "id" | "limit_ms">,
  wire: AgentWire,
  cwd: string,
  logPath?: string,
  deps?: AgentRunDeps
): Promise<void> {
  await startOwnStep(row, cwd, logPath, {
    kind: "agent",
    run: wire.run,
    go: async (say, signal, write) =>
      runAgentStep(
        { cmd: row.id, wire, cwd, say, write, signal },
        deps ?? (await realAgentDeps(wire))
      ),
  });
}
