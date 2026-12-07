/**
 * The hub's side of an account crossing the link (Labs' "Several AI
 * accounts"): the label to send with a start a chat here asks of a linked
 * machine. Kept light (the database and the flag only) as the link's
 * forwarding in server.ts loads it. Server only.
 */

import type Database from "better-sqlite3";
import { getDb } from "../db";
import { getFlag } from "../flags";
import { DEFAULT_ACCOUNT_ID } from "./types";

/**
 * The label of the account of the chat whose tmux `actor` names
 * (x-agentos-actor), when the flag is on and it isn't the default: a chat
 * on the default lets the machine use its own default. A session on
 * another machine (link:<id>) or anything unknown has none
 */
export function actorAccountLabel(
  actor: string | null | undefined,
  db: Database.Database = getDb()
): string | null {
  const tmux = actor?.trim();
  if (!tmux || !/^[\w.:-]{1,128}$/.test(tmux) || tmux.startsWith("link:"))
    return null;
  try {
    if (!getFlag("accounts")) return null;
    const row = db
      .prepare(
        `SELECT a.label AS label FROM sessions s
         JOIN ai_accounts a ON a.id = s.ai_account
         WHERE (s.tmux_name = ? OR (COALESCE(s.agent_type, 'claude') || '-' || s.id) = ?)
           AND COALESCE(s.agent_type, 'claude') = 'claude'
           AND a.is_default = 0 AND a.id <> ?
         LIMIT 1`
      )
      .get(tmux, tmux, DEFAULT_ACCOUNT_ID) as { label: string } | undefined;
    return row?.label ?? null;
  } catch {
    return null;
  }
}

/**
 * The label header's value for a call this hub forwards to a machine (URI
 * encoded), or null: only a start (POST /api/sessions) that isn't the
 * owner's browser, only to a machine that named CAP_ACCOUNTS (an older one,
 * or one offline, is never sent it), only for a chat on another account
 */
export function labelHeaderFor(input: {
  browser: boolean;
  method: string | undefined;
  path: string;
  /** The machine named CAP_ACCOUNTS; null when it isn't connected */
  machineNamed: boolean | null;
  actor: string | null;
  label?: (actor: string | null) => string | null;
}): string | null {
  if (input.browser || input.method !== "POST") return null;
  if (!/^\/api\/sessions(\?|$)/.test(input.path)) return null;
  if (input.machineNamed !== true) return null;
  const label = (input.label ?? actorAccountLabel)(input.actor);
  return label ? encodeURIComponent(label) : null;
}
