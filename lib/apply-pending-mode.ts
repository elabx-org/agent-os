/**
 * Ends a Claude session's tmux so it starts again resuming the same
 * conversation with its stored permission mode (which applies a pending
 * full access). Used by the restart route (the next attach starts it).
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { getDb, queries, type Session } from "./db";
import { readClaudeSessionMeta } from "./claude-transcript";
import { tmuxNameOf } from "./session-launch";
import { claudeDirFor } from "./ai-accounts/server";

const execFileAsync = promisify(execFile);

export type StoredModeRestart =
  | { ok: true; session: Session }
  | { ok: false; error: string };

/**
 * The caller checks who asked and that Claude is not mid-turn. `metaDir`:
 * the config folder the running Claude recorded itself in, when it isn't
 * the session's account's now (switching account, Labs' accounts)
 */
export async function restartWithStoredMode(
  session: Session,
  { metaDir }: { metaDir?: string } = {}
): Promise<StoredModeRestart> {
  const db = getDb();
  const id = session.id;
  // Only Claude sessions come here, so this is claude-<id> without a name
  const target = tmuxNameOf(session);

  // The running conversation, not the newest transcript in the folder
  const meta = await readClaudeSessionMeta(
    target,
    metaDir ?? claudeDirFor(session)
  );
  const claudeSessionId = meta?.sessionId || session.claude_session_id;
  if (!claudeSessionId) {
    return {
      ok: false,
      error: "Couldn't find this session's conversation to resume",
    };
  }
  if (claudeSessionId !== session.claude_session_id) {
    db.prepare(
      "UPDATE sessions SET claude_session_id = ?, updated_at = datetime('now') WHERE id = ?"
    ).run(claudeSessionId, id);
  }

  // The relaunch takes permission_mode; its caps are recorded anew
  queries.clearSessionPermissionPending(db).run(id);

  try {
    await execFileAsync("tmux", ["kill-session", "-t", `=${target}`]);
  } catch {
    // Not running: the next attach starts it anyway
  }
  return { ok: true, session: queries.getSession(db).get(id) as Session };
}
