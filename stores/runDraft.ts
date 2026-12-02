import { proxy, subscribe } from "valtio";

/**
 * A run's failure on its way to a chat's message box: the run page puts
 * it here and opens the chat; that chat's composer takes it once, within a
 * few seconds, and the user reads it before pressing send. The page hears
 * whether it landed, so it never says it is there when it isn't.
 */

export const RUN_DRAFT_TTL_MS = 15_000;

export interface RunDraft {
  sessionId: string;
  text: string;
  ts: number;
}

export const runDraftStore = proxy<{
  pending: RunDraft | null;
  /** The put (by its ts) a message box last took */
  landed: number | null;
}>({
  pending: null,
  landed: null,
});

// The last put, kept after it is taken. Not in the store: nothing draws it
let lastPut: { sessionId: string; ts: number } | null = null;

/** Puts a draft on its way; its ts, to hear whether it lands */
export function putRunDraft(
  sessionId: string,
  text: string,
  now = Date.now()
): number {
  runDraftStore.pending = { sessionId, text, ts: now };
  lastPut = { sessionId, ts: now };
  return now;
}

/**
 * A draft was just put on its way to this chat, taken or not: its chat
 * view stays open even with nothing said in it yet (components/Pane)
 */
export function runDraftRecent(sessionId: string, now = Date.now()): boolean {
  return (
    !!lastPut &&
    lastPut.sessionId === sessionId &&
    now - lastPut.ts <= RUN_DRAFT_TTL_MS * 2
  );
}

/** The draft for this chat, once; null when there is none or it is stale */
export function takeRunDraft(
  sessionId: string,
  now = Date.now()
): string | null {
  const p = runDraftStore.pending;
  if (!p || p.sessionId !== sessionId) return null;
  runDraftStore.pending = null;
  if (now - p.ts > RUN_DRAFT_TTL_MS) return null;
  runDraftStore.landed = p.ts;
  return p.text;
}

/**
 * True once a message box took the draft put at `ts`; false when none did
 * in time (it is then dropped, so it can't land later unseen)
 */
export function whenRunDraftLands(
  ts: number,
  wait = RUN_DRAFT_TTL_MS
): Promise<boolean> {
  return new Promise((resolve) => {
    if (runDraftStore.landed === ts) return resolve(true);
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    const stop = subscribe(runDraftStore, () => {
      if (runDraftStore.landed !== ts) return;
      done(true);
    });
    const done = (ok: boolean) => {
      stop();
      if (timer) clearTimeout(timer);
      if (!ok && runDraftStore.pending?.ts === ts) runDraftStore.pending = null;
      resolve(ok);
    };
    timer = setTimeout(() => done(false), wait);
  });
}
