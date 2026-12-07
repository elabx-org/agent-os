/**
 * The ai_accounts table (migration 95) and the chats on each account.
 * Server only.
 */

import type Database from "better-sqlite3";
import { DEFAULT_ACCOUNT_ID, type SignedIn } from "./types";

export interface AccountRow {
  id: string;
  label: string;
  provider: "claude";
  /** NULL for the default account */
  dir: string | null;
  is_default: number;
  signed_in: SignedIn | null;
  signed_in_at: number | null;
  created_at: number;
}

export interface ChatOnAccount {
  id: string;
  name: string;
}

export function createAccountStore(db: Database.Database) {
  return {
    /** Every account, the default first, then oldest first */
    list(): AccountRow[] {
      return db
        .prepare(
          `SELECT * FROM ai_accounts ORDER BY is_default DESC, created_at, id`
        )
        .all() as AccountRow[];
    },
    get(id: string): AccountRow | undefined {
      return db.prepare(`SELECT * FROM ai_accounts WHERE id = ?`).get(id) as
        | AccountRow
        | undefined;
    },
    insert(row: { id: string; label: string; dir: string; now: number }) {
      db.prepare(
        `INSERT INTO ai_accounts (id, label, provider, dir, is_default, created_at)
         VALUES (?, ?, 'claude', ?, 0, ?)`
      ).run(row.id, row.label, row.dir, row.now);
    },
    rename(id: string, label: string): boolean {
      return (
        db
          .prepare(`UPDATE ai_accounts SET label = ? WHERE id = ?`)
          .run(label, id).changes > 0
      );
    },
    remove(id: string): void {
      db.transaction(() => {
        // Settled chats and its sign-in terminals keep no account: an Undo
        // starts them under the default
        db.prepare(
          `UPDATE sessions SET ai_account = NULL WHERE ai_account = ?`
        ).run(id);
        // Projects that named it name none again (migration 97)
        db.prepare(
          `UPDATE projects SET ai_account = NULL WHERE ai_account = ?`
        ).run(id);
        db.prepare(
          `DELETE FROM ai_accounts WHERE id = ? AND is_default = 0`
        ).run(id);
      })();
    },
    setSignedIn(id: string, state: SignedIn, now: number): void {
      db.prepare(
        `UPDATE ai_accounts SET signed_in = ?, signed_in_at = ? WHERE id = ?`
      ).run(state, now, id);
    },
    /**
     * Claude chats on the account that aren't settled (paused ones count;
     * an account's sign-in terminal doesn't)
     */
    chatsOn(id: string): ChatOnAccount[] {
      if (id === DEFAULT_ACCOUNT_ID)
        return db
          .prepare(
            `SELECT id, name FROM sessions
             WHERE ai_account IS NULL AND settled_at IS NULL
               AND COALESCE(agent_type, 'claude') = 'claude'`
          )
          .all() as ChatOnAccount[];
      return db
        .prepare(
          `SELECT id, name FROM sessions
           WHERE ai_account = ? AND settled_at IS NULL
             AND COALESCE(agent_type, 'claude') = 'claude'`
        )
        .all(id) as ChatOnAccount[];
    },
    /** How many unsettled chats each account has */
    counts(): Map<string, number> {
      const rows = db
        .prepare(
          `SELECT COALESCE(ai_account, '${DEFAULT_ACCOUNT_ID}') AS id, COUNT(*) AS n
           FROM sessions WHERE settled_at IS NULL
             AND COALESCE(agent_type, 'claude') = 'claude' GROUP BY 1`
        )
        .all() as { id: string; n: number }[];
      return new Map(rows.map((r) => [r.id, r.n]));
    },
    /** A project's account column (migration 97); undefined: no project */
    projectAccount(projectId: string): string | null | undefined {
      const row = db
        .prepare(`SELECT ai_account FROM projects WHERE id = ?`)
        .get(projectId) as { ai_account: string | null } | undefined;
      return row ? row.ai_account : undefined;
    },
    /** Sets a project's account column; false when there is no such project */
    setProjectAccount(projectId: string, value: string | null): boolean {
      return (
        db
          .prepare(
            `UPDATE projects SET ai_account = ?, updated_at = datetime('now')
             WHERE id = ? AND is_uncategorized = 0`
          )
          .run(value, projectId).changes > 0
      );
    },
    /** A chat's account column */
    setSessionAccount(sessionId: string, account: string | null): void {
      db.prepare(`UPDATE sessions SET ai_account = ? WHERE id = ?`).run(
        account === DEFAULT_ACCOUNT_ID ? null : account,
        sessionId
      );
    },
  };
}

export type AccountStore = ReturnType<typeof createAccountStore>;
