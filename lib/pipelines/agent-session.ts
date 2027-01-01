/**
 * A Claude session AgentOS starts on this server for work of its own (a
 * pipeline's agent step, a research run, a comparison's chat, which may
 * name its agent and model): started through this server's
 * sessions API, never with full access, marked as a job's so it can't send
 * jobs or run commands itself, its folder's trust question answered; then
 * looked at until its turn is over, and ended. Server only.
 */

import { getDb, queries, type Session } from "../db";
import type { AgentLook } from "./agent-run";

const sessionOf = (id: string) =>
  (queries.getSession(getDb()).get(id) as Session | undefined) ?? null;

export interface MarkedStart {
  name: string;
  cwd: string;
  prompt: string;
  /** "manual" or what the owner chose for jobs; never full access */
  permissionMode: string;
  /** The job mark: the run it is part of, and its title */
  job: { id: string; title: string };
  /** Left out: Claude */
  agentType?: string;
  /** Left out or null: the agent's default, as the sessions API picks it */
  model?: string | null;
}

/** Starts the session; answers its id */
export async function startMarkedClaude(input: MarkedStart): Promise<string> {
  const [runner, started, move] = await Promise.all([
    import("../jobs/runner"),
    import("../session-started-by"),
    import("../session-move"),
  ]);
  if (input.permissionMode === "bypassPermissions")
    throw new Error("Never full access");
  const { session } = await runner.localApi<{ session: Session }>(
    "POST",
    "/api/sessions",
    {
      name: input.name.slice(0, 80),
      workingDirectory: input.cwd,
      projectId: "uncategorized",
      agentType: input.agentType ?? "claude",
      ...(input.model ? { model: input.model } : {}),
      autoApprove: false,
      permissionMode: input.permissionMode,
      useWorktree: false,
      initialPrompt: input.prompt,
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
        job: { id: input.job.id, title: input.job.title, chat: null },
      }),
      session.id
    );
  // Its folder holds only what AgentOS put there: its trust question is answered
  void move.trustScreen(session, true).catch(() => {});
  return session.id;
}

/** Where the session is: working, asking, its turn over (with its last words), or gone */
export async function lookAtSession(id: string): Promise<AgentLook> {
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
}

/** Ends the session, as a finished job's */
export async function endSession(id: string): Promise<void> {
  const session = sessionOf(id);
  if (!session) return;
  const settle = await import("../settle");
  await settle.settleSession(session, { reason: "job_done", force: true });
}

/** The session is still in AgentOS's list */
export const sessionExists = (id: string): boolean => sessionOf(id) !== null;
