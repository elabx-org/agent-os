/**
 * Where a pipeline's agent step runs inside the command runner
 * (lib/commands/runner.ts): as a step AgentOS does itself
 * (lib/pipelines/sim-exec.ts startOwnStep), with this machine's real
 * session machinery, the same a job uses (lib/jobs/runner.ts): its own
 * session started through this server's API in the run's copy, the
 * permission mode the owner chose for jobs here, the job's mark on it (so
 * it can't send jobs or run commands of its own), and its end. Server only.
 */

import { getDb, queries, type Session } from "../db";
import type { JobRow } from "../jobs/store";
import { runAgentStep, type AgentLook, type AgentRunDeps } from "./agent-run";
import type { AgentWire } from "./extra-steps";
import { abortableSleep } from "./sim-run";
import { startOwnStep } from "./sim-exec";

const sessionOf = (id: string) =>
  (queries.getSession(getDb()).get(id) as Session | undefined) ?? null;

async function realAgentDeps(wire: AgentWire): Promise<AgentRunDeps> {
  const [machine, peer, runner, settings, started, move, settle] =
    await Promise.all([
      import("../link/machine"),
      import("../backup/peer"),
      import("../jobs/runner"),
      import("../jobs/settings"),
      import("../session-started-by"),
      import("../session-move"),
      import("../settle"),
    ]);
  return {
    allowed: () => machine.hubCommands() && machine.hubAgents() === true,
    machineName: () => peer.here().name,
    from: () => "its server",
    strip: (cwd) => runner.stripAgentConfig(cwd),
    start: async ({ cwd, prompt, title }) => {
      const { session } = await runner.localApi<{ session: Session }>(
        "POST",
        "/api/sessions",
        {
          name: `Pipeline: ${title}`.slice(0, 80),
          workingDirectory: cwd,
          projectId: "uncategorized",
          agentType: "claude",
          // What the owner chose for jobs on this machine, never full access
          autoApprove: false,
          permissionMode: settings.jobMode(),
          useWorktree: false,
          initialPrompt: prompt,
          launch: true,
        }
      );
      // Marked as a job's: it can't send jobs or run commands itself
      const by = started.parseStartedBy(session.started_by);
      getDb()
        .prepare(`UPDATE sessions SET started_by = ? WHERE id = ?`)
        .run(
          JSON.stringify({
            ...(by ?? {
              machineId: "hub",
              machine: "its server",
              depth: 1,
              at: Date.now(),
            }),
            job: { id: wire.run, title: wire.title, chat: null },
          }),
          session.id
        );
      // The copy's own Claude files were taken out: its trust question is answered
      void move.trustScreen(session, true).catch(() => {});
      return session.id;
    },
    look: async (id): Promise<AgentLook> => {
      const session = sessionOf(id);
      if (!session) return { kind: "gone" };
      const [launch, origin, reply] = await Promise.all([
        import("../session-launch"),
        import("../agent-origin"),
        import("../session-reply-context"),
      ]);
      if (!(await launch.isRunning(session))) return { kind: "gone" };
      const [context, prompt] = await Promise.all([
        reply.sessionReplyContext(session).catch(() => null),
        origin.readScreenPrompt(launch.tmuxNameOf(session)).catch(() => null),
      ]);
      if (prompt && (!context || context.kind === "working"))
        return {
          kind: "waiting",
          question: prompt.question || prompt.title || null,
        };
      if (!context || context.kind === "working") return { kind: "working" };
      if (context.kind === "ask" || context.kind === "permission")
        return {
          kind: "waiting",
          question: context.question ?? context.excerpt ?? null,
        };
      return { kind: "done", text: context.text || context.excerpt || "" };
    },
    end: async (id) => {
      const session = sessionOf(id);
      if (session)
        await settle.settleSession(session, {
          reason: "job_done",
          force: true,
        });
    },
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
