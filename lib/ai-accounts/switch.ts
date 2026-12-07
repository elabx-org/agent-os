/**
 * Moving a Claude chat to another AI account (Labs' "Several AI
 * accounts") and carrying on the SAME conversation there: the column is
 * set and, if the chat runs, it restarts through the restart route's
 * machinery (lib/apply-pending-mode.ts) and starts again with `--resume
 * <its Claude session id>` under the new account's config. Conversations
 * are shared through the projects/ link (./links.ts).
 *
 * If real Claude Code can't resume a conversation under another config
 * folder, the way on is a fresh start from the chat's summary under the
 * new account: POST /api/sessions/<id>/summarize {aiAccount}, which takes
 * the owner's pick. `deps.restart` + `deps.launch` below are the two calls
 * that change for that. Server only.
 */

import { getDb, queries, type Session } from "../db";
import type { StoredModeRestart } from "../apply-pending-mode";
import { accountStore, claudeDirFor, setSessionAccount } from "./server";
import { DEFAULT_ACCOUNT_ID } from "./types";

export interface SwitchDeps {
  /** Its tmux runs */
  running(session: Session): Promise<boolean>;
  /** Claude is mid-turn (its state says busy and its screen agrees) */
  busy(session: Session): Promise<boolean>;
  /** Ends its tmux, keeping the conversation to resume; `metaDir`: where
   * the running Claude recorded itself (the account it was on) */
  restart(session: Session, metaDir: string): Promise<StoredModeRestart>;
  /** Starts it again (lib/session-launch.ts launchSession) */
  launch(session: Session): Promise<unknown>;
  /** The chat's activity line, "Now on <label>" */
  log(session: Session, label: string): void;
  /** A pending raise the phone approved was applied by the restart */
  spent?(sessionId: string): void;
}

export type SwitchResult =
  | {
      ok: true;
      session: Session;
      changed: boolean;
      restarted: boolean;
      /** Switched, but starting it again failed */
      launchError?: string;
    }
  | { ok: false; status: number; error: string; busy?: true };

/**
 * Switches `session` to `target` (null: the default). Refused while Claude
 * is mid-turn unless `force`. `launch: false` leaves the start to the next
 * attach (the page's), as a restart does
 */
export async function switchAccount(
  session: Session,
  target: string | null,
  opts: { force?: boolean; launch?: boolean },
  deps: SwitchDeps
): Promise<SwitchResult> {
  const db = getDb();
  const from = session.ai_account ?? null;
  if (from === target)
    return { ok: true, session, changed: false, restarted: false };

  const running = await deps.running(session);
  if (running && !opts.force && (await deps.busy(session))) {
    return {
      ok: false,
      status: 409,
      error: "Claude is busy. Switch when this turn ends",
      busy: true,
    };
  }

  const metaDir = claudeDirFor(session);
  setSessionAccount(session.id, target);
  let updated = queries.getSession(db).get(session.id) as Session;
  if (running) {
    const restarted = await deps.restart(updated, metaDir);
    if (!restarted.ok) {
      setSessionAccount(session.id, from);
      return { ok: false, status: 409, error: restarted.error };
    }
    deps.spent?.(session.id);
    updated = restarted.session;
  }
  const label =
    accountStore().get(target ?? DEFAULT_ACCOUNT_ID)?.label ?? "Default";
  deps.log(updated, label);
  if (running && opts.launch !== false) {
    try {
      await deps.launch(updated);
    } catch (error) {
      return {
        ok: true,
        session: updated,
        changed: true,
        restarted: true,
        launchError: error instanceof Error ? error.message : "Unknown error",
      };
    }
  }
  return { ok: true, session: updated, changed: true, restarted: running };
}
