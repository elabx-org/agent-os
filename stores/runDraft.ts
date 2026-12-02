import { proxy } from "valtio";

/**
 * A run's failure on its way to a chat's message box: the run page puts
 * it here and opens the chat; that chat's composer takes it once, within a
 * few seconds, and the user reads it before pressing send.
 */

export const RUN_DRAFT_TTL_MS = 15_000;

export interface RunDraft {
  sessionId: string;
  text: string;
  ts: number;
}

export const runDraftStore = proxy<{ pending: RunDraft | null }>({
  pending: null,
});

export function putRunDraft(sessionId: string, text: string, now = Date.now()) {
  runDraftStore.pending = { sessionId, text, ts: now };
}

/** The draft for this chat, once; null when there is none or it is stale */
export function takeRunDraft(
  sessionId: string,
  now = Date.now()
): string | null {
  const p = runDraftStore.pending;
  if (!p || p.sessionId !== sessionId) return null;
  runDraftStore.pending = null;
  return now - p.ts <= RUN_DRAFT_TTL_MS ? p.text : null;
}
