/**
 * A background agent's "needs you", once per request it is blocked on
 * (lib/push/watcher.ts pollAgents). The key is the id of the last tool call
 * in its conversation (lib/claude-background.ts backgroundAgentPromptKey);
 * "blocked" stands in for it when the conversation can't be read.
 */

export const BLOCKED_FALLBACK = "blocked";

export interface AgentOnce {
  /** Announce agentNeedsYou now */
  announce: boolean;
  /** What to remember as announced; undefined forgets it */
  next: string | undefined;
}

/**
 * @param state the agent's state in this list
 * @param before its state in the last list (undefined when new)
 * @param key the request it waits on, null when unreadable
 * @param announced what was announced for it last (undefined when nothing)
 */
export function agentOnce(
  state: string,
  before: string | undefined,
  key: string | null,
  announced: string | undefined
): AgentOnce {
  if (state !== "blocked") return { announce: false, next: undefined };
  const next = key ?? BLOCKED_FALLBACK;
  if (before !== "blocked") return { announce: true, next };
  // Still blocked: a new request between two lists is another "needs you";
  // a key read for the first time in place of the fallback is not
  const fresh =
    key !== null &&
    announced !== undefined &&
    announced !== BLOCKED_FALLBACK &&
    key !== announced;
  return { announce: fresh, next: key ?? announced ?? BLOCKED_FALLBACK };
}
