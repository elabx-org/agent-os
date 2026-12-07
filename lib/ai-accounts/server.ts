/**
 * Labs' "Several AI accounts", the server side: which config folder a chat
 * runs under and is read from, the environment its launch gets, the
 * accounts as the API lists them, and who may pick one for a new chat.
 *
 * Flag off: every function here answers as if no account existed (Claude's
 * own config, nothing exported), whatever a row says. Server only.
 */

import fs from "fs";
import os from "os";
import path from "path";
import { getDb, queries, type Session } from "../db";
import { getFlag } from "../flags";
import { claudeDir } from "../claude-transcript";
import { isLimitShown } from "../limits/types";
import { otherAccountsFor } from "../limits/card";
import { limitFromUsage } from "../limits/detect";
import { cachedClaudeUsage, type UsageAccount } from "../claude-usage";
import {
  accountDirFor,
  accountsRoot,
  linkAccount,
  moveAccountDirAside,
  signedInState,
  SHARED_ENTRIES,
  type LinkReport,
} from "./links";
import { createAccountStore, type AccountRow } from "./store";
import {
  DEFAULT_ACCOUNT_ID,
  NEW_CHATS_ACCOUNT_KEY,
  accountOf,
  cleanLabel,
  cleanRanAs,
  slugFor,
  type AiAccount,
  type AiAccountLabel,
  type OtherAccount,
  type RanAs,
  type SessionAccount,
} from "./types";
import { matchLabel, projectAccountId, ranAsOf, type MatchRow } from "./match";

/** Labs' accounts flag; any failure to read it counts as off */
export function accountsOn(): boolean {
  try {
    return getFlag("accounts");
  } catch {
    return false;
  }
}

export const accountStore = () => createAccountStore(getDb());

type HasAccount = Pick<Session, "ai_account"> &
  Partial<Pick<Session, "agent_type">>;

/** The row of a chat's account when the flag is on and it isn't the default */
function ownRow(
  target: HasAccount | string | null | undefined
): AccountRow | null {
  const id = typeof target === "string" ? target : target?.ai_account;
  if (!id || id === DEFAULT_ACCOUNT_ID || !accountsOn()) return null;
  const row = accountStore().get(id);
  return row?.dir ? row : null;
}

/**
 * The Claude config folder a chat (or an account id) runs under: the
 * account's own folder, else Claude's own config (claudeDir()). For what is
 * NOT shared through the links: sessions/<pid>.json, .claude.json,
 * history.jsonl, the sign-in, the background agents
 */
export function claudeDirFor(
  target: HasAccount | string | null | undefined
): string {
  return ownRow(target)?.dir ?? claudeDir();
}

/** The chat whose tmux this is, for readers that only know the tmux */
export function claudeDirForTmux(tmuxName: string): string {
  if (!accountsOn()) return claudeDir();
  try {
    const row = getDb()
      .prepare(
        `SELECT ai_account FROM sessions
         WHERE tmux_name = ? OR (COALESCE(agent_type, 'claude') || '-' || id) = ?
         LIMIT 1`
      )
      .get(tmuxName, tmuxName) as { ai_account: string | null } | undefined;
    return claudeDirFor(row?.ai_account ?? null);
  } catch {
    return claudeDir();
  }
}

/**
 * Where Claude records a project's trust and last session for a chat:
 * the account's own .claude.json, else the default's (inside
 * CLAUDE_CONFIG_DIR when the server has one set, else ~/.claude.json)
 */
export function claudeJsonFiles(
  target: HasAccount | null | undefined
): string[] {
  const row = ownRow(target);
  if (row?.dir) return [path.join(row.dir, ".claude.json")];
  return [
    path.join(claudeDir(), ".claude.json"),
    path.join(os.homedir(), ".claude.json"),
  ];
}

/** Every config folder a running Claude could have recorded itself in */
export function allClaudeDirs(): string[] {
  const dirs = [claudeDir()];
  if (!accountsOn()) return dirs;
  try {
    for (const row of accountStore().list())
      if (row.dir && !dirs.includes(row.dir)) dirs.push(row.dir);
  } catch {
    // The default's alone
  }
  return dirs;
}

/** What a launch exports: only CLAUDE_CONFIG_DIR, only for another account */
export type AccountEnv = { CLAUDE_CONFIG_DIR: string };

/**
 * A chat's launch environment: a Claude chat on another account (or that
 * account's sign-in terminal, a shell session carrying it); null for the
 * default, any other agent, or the flag off
 */
export function accountEnvFor(
  session: HasAccount | null | undefined
): AccountEnv | null {
  if (!session?.ai_account) return null;
  const agent = session.agent_type || "claude";
  if (agent !== "claude" && agent !== "shell") return null;
  const row = ownRow(session);
  return row?.dir ? { CLAUDE_CONFIG_DIR: row.dir } : null;
}

/**
 * accountEnvFor, with the account's links re-checked first (made where
 * missing, never over anything real). A link problem doesn't stop the
 * launch: it is logged, and the list shows it
 */
export function prepareAccountLaunch(
  session: HasAccount | null | undefined
): AccountEnv | null {
  const env = accountEnvFor(session);
  if (!env) return env;
  try {
    const report = linkAccount(claudeDir(), env.CLAUDE_CONFIG_DIR);
    if (report.blocked.length)
      console.warn(
        `[accounts] ${session?.ai_account}: not linked, something is there: ${report.blocked.join(", ")}`
      );
  } catch (error) {
    console.warn(`[accounts] ${session?.ai_account}: links:`, error);
  }
  return env;
}

/** The usage client's account for a chat; null for the default */
export function usageAccountFor(
  target: HasAccount | string | null | undefined
): UsageAccount | null {
  const row = ownRow(target);
  return row?.dir ? { id: row.id, dir: row.dir } : null;
}

/** What is wrong with an account's links, without changing anything */
export function linkProblems(row: AccountRow): string[] {
  if (!row.dir) return [];
  const problems: string[] = [];
  const from = claudeDir();
  for (const name of SHARED_ENTRIES) {
    const target = path.join(from, name);
    if (!fs.existsSync(target)) continue;
    const link = path.join(row.dir, name);
    try {
      const st = fs.lstatSync(link);
      if (!st.isSymbolicLink()) problems.push(`${name}: a real file is there`);
      else if (fs.readlinkSync(link) !== target)
        problems.push(`${name}: points elsewhere`);
    } catch {
      problems.push(`${name}: not linked`);
    }
  }
  return problems;
}

function signedInOf(row: AccountRow): AiAccount["signedIn"] {
  return signedInState(row.dir ?? claudeDir());
}

/**
 * The account new chats start on when they name none: the owner's stored
 * choice while that account exists, else the default
 */
export function newChatsAccountId(): string {
  try {
    const row = queries.getPreference(getDb()).get(NEW_CHATS_ACCOUNT_KEY) as
      | { value: string }
      | undefined;
    const id: unknown = row ? JSON.parse(row.value) : null;
    if (typeof id === "string" && accountStore().get(id)) return id;
  } catch {
    // The default
  }
  return DEFAULT_ACCOUNT_ID;
}

/** The same as a sessions.ai_account value: null for the default */
export function newChatsAccount(): string | null {
  if (!accountsOn()) return null;
  const id = newChatsAccountId();
  const row = accountStore().get(id);
  return row && !row.is_default ? row.id : null;
}

/**
 * Makes `id` the account new chats start on. Which account is Claude's own
 * config (the one that can't be removed) never changes
 */
export function setNewChatsAccount(id: string): AiAccount {
  if (!accountStore().get(id)) throw new AccountError("No such account", 404);
  queries
    .upsertPreference(getDb())
    .run(NEW_CHATS_ACCOUNT_KEY, JSON.stringify(id));
  return accountView(id)!;
}

/** The accounts as the owner's page sees them */
export function listAccounts(now = Date.now()): AiAccount[] {
  const store = accountStore();
  const counts = store.counts();
  const forNewChats = newChatsAccountId();
  return store.list().map((row) => {
    const signedIn = signedInOf(row);
    if (signedIn !== row.signed_in) store.setSignedIn(row.id, signedIn, now);
    const problems = linkProblems(row);
    return {
      id: row.id,
      label: row.label,
      provider: row.provider,
      isDefault: !!row.is_default,
      forNewChats: row.id === forNewChats,
      dir: row.dir,
      signedIn,
      createdAt: row.created_at,
      chats: counts.get(row.id) ?? 0,
      ...(problems.length ? { linkProblems: problems } : {}),
    };
  });
}

/** One account as the page sees it */
export function accountView(id: string): AiAccount | null {
  return listAccounts().find((a) => a.id === id) ?? null;
}

/** The accounts as a chat may see them: labels only */
export function listAccountLabels(): AiAccountLabel[] {
  return accountStore()
    .list()
    .map((row) => ({
      id: row.id,
      label: row.label,
      isDefault: !!row.is_default,
    }));
}

export interface CreateAccountDeps {
  /** Registers the agent-os MCP server for the new config (lib/register-mcp.ts) */
  registerMcp?: (dir: string) => Promise<void>;
  now?: () => number;
}

export class AccountError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

/**
 * A new account: its id from the label (never a path from the request),
 * its folder (0700) beside AgentOS's home, its links, its row, and the
 * agent-os MCP server registered for it
 */
export async function createAccount(
  rawLabel: unknown,
  deps: CreateAccountDeps = {}
): Promise<AiAccount> {
  const label = cleanLabel(rawLabel);
  if (!label) throw new AccountError("Give the account a name", 400);
  const store = accountStore();
  const root = accountsRoot();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const base = slugFor(label) || "account";
  let id = base;
  for (
    let n = 2;
    store.get(id) || fs.existsSync(accountDirFor(id, root));
    n++
  ) {
    id = `${base}-${n}`;
    if (n > 999) throw new AccountError("Couldn't name the account", 500);
  }
  const dir = accountDirFor(id, root);
  let report: LinkReport;
  try {
    report = linkAccount(claudeDir(), dir);
  } catch (error) {
    throw new AccountError(
      error instanceof Error ? error.message : "Couldn't make its folder",
      500
    );
  }
  const now = (deps.now ?? Date.now)();
  store.insert({ id, label, dir, now });
  if (report.blocked.length)
    console.warn(`[accounts] ${id}: not linked: ${report.blocked.join(", ")}`);
  if (deps.registerMcp) {
    await deps
      .registerMcp(dir)
      .catch((error) =>
        console.warn(`[accounts] ${id}: MCP registration:`, error)
      );
  }
  const view = accountView(id);
  if (!view) throw new AccountError("Couldn't add the account", 500);
  return view;
}

/** A new label; the default may be renamed too */
export function renameAccount(id: string, rawLabel: unknown): AiAccount {
  const label = cleanLabel(rawLabel);
  if (!label) throw new AccountError("Give the account a name", 400);
  if (!accountStore().rename(id, label))
    throw new AccountError("No such account", 404);
  return accountView(id)!;
}

/**
 * The account a copy of `source` (fork, fresh start, handoff, worker)
 * starts under: the owner's pick when given, else the source's. Claude
 * only, flag on only
 */
export function carriedAccount(
  source: HasAccount,
  agentType: string,
  picked?: { id: string | null }
): string | null {
  if (!accountsOn() || agentType !== "claude") return null;
  if (picked) return picked.id;
  return source.ai_account ?? null;
}

/** Records a chat's account (null: the default) */
export function setSessionAccount(sessionId: string, id: string | null): void {
  accountStore().setSessionAccount(sessionId, id);
}

/** Accounts a limit shows on now: a chat on it, or its own figures */
export function limitedAccountIds(
  sessions: readonly Session[],
  now = Date.now()
): Set<string> {
  const limited = new Set<string>();
  for (const s of sessions) if (isLimitShown(s, now)) limited.add(accountOf(s));
  for (const row of accountStore().list()) {
    if (limited.has(row.id)) continue;
    const usage = cachedClaudeUsage(
      row.dir ? { id: row.id, dir: row.dir } : null
    );
    if (limitFromUsage(usage, now)) limited.add(row.id);
  }
  return limited;
}

/**
 * Sessions as the API answers them with the flag on: `aiAccount` (id and
 * label) on Claude chats, and `otherAccounts` on a limited one, for the
 * card's "Carry on with ...". Flag off: the sessions as they are
 */
export function withAccounts<S extends Session>(
  sessions: S[],
  now = Date.now()
): (S & {
  aiAccount?: SessionAccount;
  otherAccounts?: OtherAccount[];
  ranAs?: RanAs;
})[] {
  if (!accountsOn()) return sessions;
  const rows = accountStore().list();
  const labels = new Map(rows.map((r) => [r.id, r.label]));
  const anyLimited = sessions.some((s) => isLimitShown(s, now));
  const limited = anyLimited
    ? limitedAccountIds(sessions, now)
    : new Set<string>();
  return sessions.map((s) => {
    if ((s.agent_type || "claude") !== "claude") return s;
    const id = accountOf(s);
    const aiAccount = {
      id: labels.has(id) ? id : DEFAULT_ACCOUNT_ID,
      label: labels.get(id) ?? labels.get(DEFAULT_ACCOUNT_ID) ?? "Default",
    };
    // The hub named an account by its label when it started this chat
    const ranAs = cleanRanAs(s.ran_as ?? null);
    const extra = ranAs ? { ranAs } : {};
    if (!isLimitShown(s, now)) return { ...s, aiAccount, ...extra };
    return {
      ...s,
      aiAccount,
      ...extra,
      otherAccounts: otherAccountsFor(aiAccount.id, rows, limited),
    };
  });
}

/** An account's label by id (null: the default); "Default" when unknown */
export function accountLabelOf(id: string | null): string {
  const store = accountStore();
  return (
    store.get(id ?? DEFAULT_ACCOUNT_ID)?.label ??
    store.get(DEFAULT_ACCOUNT_ID)?.label ??
    "Default"
  );
}

/**
 * A project's account as a new chat there starts on it: {id} (null: the
 * default, named outright) when it names one that still exists; undefined
 * when it names none, the flag is off, or there is no such project
 */
export function projectAccountOf(
  projectId: unknown
): { id: string | null } | undefined {
  if (typeof projectId !== "string" || !accountsOn()) return undefined;
  try {
    const store = accountStore();
    const value = store.projectAccount(projectId);
    if (!value || !store.get(value)) return undefined;
    return { id: projectAccountId(value) };
  } catch {
    return undefined;
  }
}

/**
 * Names (or clears, null) a project's account. Throws AccountError for an
 * account or a project that isn't there. The route decides who may
 */
export function setProjectAccount(projectId: string, value: string | null) {
  const store = accountStore();
  const id = value === null ? null : (store.get(value)?.id ?? null);
  if (value !== null && !id) throw new AccountError("Unknown account", 400);
  if (!store.setProjectAccount(projectId, id))
    throw new AccountError("Project not found or cannot be modified", 404);
}

/** The project's account column as stored, for a change check */
export function storedProjectAccount(projectId: string): string | null {
  try {
    return accountStore().projectAccount(projectId) ?? null;
  } catch {
    return null;
  }
}

/** This machine's accounts as a label is matched against them */
function matchRows(): MatchRow[] {
  return accountStore()
    .list()
    .map((row) => ({
      id: row.id,
      label: row.label,
      isDefault: !!row.is_default,
      signedIn: signedInOf(row),
    }));
}

/**
 * A label the hub sent (lib/ai-accounts/match.ts): this machine's account
 * of that name, else `fallback` (the account the chat would start on
 * without it), and what to report. The label is looked up only
 */
export function resolveLinkLabel(
  wanted: string,
  fallback: string | null
): { id: string | null; matched: boolean; ranAs: RanAs } {
  const on = accountsOn();
  const match = matchLabel(wanted, on ? matchRows() : [], on);
  const id = match.matched ? match.id : on ? fallback : null;
  return {
    id,
    matched: match.matched,
    ranAs: ranAsOf(wanted, match, accountLabelOf(id)),
  };
}

/** Records which account a chat the hub started here ran as */
export function setSessionRanAs(sessionId: string, ranAs: RanAs): void {
  getDb()
    .prepare(`UPDATE sessions SET ran_as = ? WHERE id = ?`)
    .run(JSON.stringify(ranAs), sessionId);
}

/**
 * The label the hub sends with a chat's work for another machine: the
 * chat's account's, when the flag is on and it isn't the default (a chat
 * on the default lets the machine use its own default). Never anything
 * but the label
 */
export function labelToSend(
  session: Pick<Session, "ai_account" | "agent_type"> | null | undefined
): string | null {
  if (!session || !accountsOn()) return null;
  if ((session.agent_type || "claude") !== "claude") return null;
  const id = session.ai_account;
  if (!id || id === DEFAULT_ACCOUNT_ID) return null;
  return accountStore().get(id)?.label ?? null;
}

/**
 * Removes an account: refused for the default and while chats use it;
 * its folder is moved aside (`<id>.removed-<ms>`), never deleted, and
 * nothing it links to is touched. Returns where the folder went
 */
export function removeAccount(id: string): { movedTo: string | null } {
  const store = accountStore();
  const row = store.get(id);
  if (!row) throw new AccountError("No such account", 404);
  if (row.is_default || !row.dir)
    throw new AccountError("The default account can't be removed", 400);
  const chats = store.chatsOn(id);
  if (chats.length)
    throw new AccountError(
      chats.length === 1
        ? `${chats[0].name} is on this account: move it to another first`
        : `${chats.length} chats are on this account: move them to another first`,
      409,
      { chats }
    );
  let movedTo: string | null;
  try {
    movedTo = moveAccountDirAside(row.dir);
  } catch (error) {
    throw new AccountError(
      error instanceof Error ? error.message : "Couldn't move its folder",
      500
    );
  }
  store.remove(id);
  // New chats were starting on it: back to the default
  if (newChatsAccountId() === DEFAULT_ACCOUNT_ID)
    queries
      .upsertPreference(getDb())
      .run(NEW_CHATS_ACCOUNT_KEY, JSON.stringify(DEFAULT_ACCOUNT_ID));
  return { movedTo };
}
