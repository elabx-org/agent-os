/**
 * Labs' Usage on the server: where the transcripts are, one pass at a time
 * (the loop's or Scan now's), the folders mapped onto AgentOS projects,
 * and GET /api/usage's answer. The limits are the cached figures of
 * /api/claude-usage (lib/claude-usage.ts cachedClaudeUsage): nothing here
 * asks Anthropic anything or reads a sign-in. Server only.
 */

import os from "os";
import path from "path";
import { cachedClaudeUsage } from "@/lib/claude-usage";
import { claudeDir } from "@/lib/claude-transcript";
import { getDb } from "@/lib/db";
import { accountStore, accountsOn } from "@/lib/ai-accounts/server";
import { DEFAULT_ACCOUNT_ID } from "@/lib/ai-accounts/types";
import { PRICES_AS_OF } from "./prices";
import { KEEP_MS, scanPass, type Found, type HourRow } from "./scan";
import { pruneUsage, usageStore } from "./store";
import {
  rowsFrom,
  summarize,
  type ProjectOf,
  type ProjectRef,
} from "./summary";
import type {
  PassResult,
  UsageAccountTotal,
  UsageAnswer,
  UsageRange,
  UsageScanState,
} from "./types";

/** Claude Code's transcripts; AGENTOS_USAGE_ROOT points a test elsewhere */
export function usageRoot(): string {
  return process.env.AGENTOS_USAGE_ROOT || path.join(claudeDir(), "projects");
}

/** Bytes a pass may read; AGENTOS_USAGE_PASS_BYTES for a test */
function passBudget(): number | undefined {
  const raw = Number(process.env.AGENTOS_USAGE_PASS_BYTES);
  return Number.isFinite(raw) && raw >= 1024 ? raw : undefined;
}

interface PassState {
  running: Promise<PassResult> | null;
  last: UsageScanState;
  /** What the last pass didn't reach, and when: read next without a walk */
  pending: { files: Found[]; at: number } | null;
}

// On globalThis: server.ts (the loop) and Next's bundle (the routes) load
// separate copies of this module
const shared = globalThis as unknown as { __agentosUsagePass?: PassState };
const state = (): PassState =>
  (shared.__agentosUsagePass ??= {
    running: null,
    last: { lastPassAt: null, files: 0, behind: false },
    pending: null,
  });

/** A list of files still to read is used this long, then walked afresh */
const PENDING_MAX_MS = 10 * 60_000;

/**
 * One pass; a second caller while one runs gets that one's result. While
 * catching up it carries on with the files the pass before didn't reach,
 * without walking the whole folder again
 */
export function runUsagePass(): Promise<PassResult> {
  const s = state();
  if (s.running) return s.running;
  s.running = (async () => {
    const now = Date.now();
    const carryOn =
      s.pending && now - s.pending.at < PENDING_MAX_MS
        ? s.pending.files
        : undefined;
    const outcome = await scanPass({
      root: usageRoot(),
      store: usageStore(),
      now,
      budgetBytes: passBudget(),
      pending: carryOn,
    });
    if (!carryOn) pruneUsage(now - KEEP_MS);
    s.pending = outcome.more ? { files: outcome.pending, at: now } : null;
    s.last = {
      lastPassAt: Date.now(),
      files: carryOn ? s.last.files : outcome.files,
      behind: outcome.more,
    };
    const { files, read, bytes, messages, more } = outcome;
    return { files, read, bytes, messages, more };
  })().finally(() => {
    s.running = null;
  });
  return s.running;
}

export function usageScanState(): UsageScanState {
  return { ...state().last };
}

/** Forgets everything read; the passes after read it all again */
export function clearUsage(): void {
  usageStore().clear();
  state().last = { lastPassAt: null, files: 0, behind: true };
  state().pending = null;
}

function expandHome(dir: string): string {
  if (dir === "~") return os.homedir();
  if (dir.startsWith("~/")) return path.join(os.homedir(), dir.slice(2));
  return dir;
}

/**
 * Folders onto AgentOS projects: the chat AgentOS started (its Claude
 * session id), else the project whose folder (or a session's worktree)
 * holds it, else the folder by its own name
 */
export function projectMapper(): ProjectOf {
  const db = getDb();
  const projects = db
    .prepare(
      `SELECT id, name, working_directory, is_uncategorized FROM projects`
    )
    .all() as {
    id: string;
    name: string;
    working_directory: string;
    is_uncategorized: number;
  }[];
  const named = new Map(
    projects.filter((p) => !p.is_uncategorized).map((p) => [p.id, p.name])
  );
  const sessions = db
    .prepare(
      `SELECT claude_session_id, project_id, worktree_path FROM sessions
       WHERE project_id IS NOT NULL`
    )
    .all() as {
    claude_session_id: string | null;
    project_id: string;
    worktree_path: string | null;
  }[];
  const byChat = new Map<string, string>();
  const dirs: { dir: string; id: string }[] = [];
  const home = os.homedir();
  const addDir = (raw: string | null, id: string) => {
    if (!raw || !named.has(id)) return;
    const dir = path.resolve(expandHome(raw));
    if (dir === "/" || dir === home) return;
    dirs.push({ dir, id });
  };
  for (const p of projects) addDir(p.working_directory, p.id);
  for (const s of sessions) {
    if (!named.has(s.project_id)) continue;
    if (s.claude_session_id) byChat.set(s.claude_session_id, s.project_id);
    addDir(s.worktree_path, s.project_id);
  }
  dirs.sort((a, b) => b.dir.length - a.dir.length);

  const ref = (id: string): ProjectRef => ({
    key: id,
    name: named.get(id)!,
    projectId: id,
  });
  return (cwd, chat) => {
    const byId = byChat.get(chat);
    if (byId) return ref(byId);
    const hit = dirs.find((d) => cwd === d.dir || cwd.startsWith(`${d.dir}/`));
    if (hit) return ref(hit.id);
    const name =
      cwd === "unknown" ? "Unknown folder" : path.basename(cwd) || cwd;
    return { key: `cwd:${name}`, name, projectId: null };
  };
}

export function usageAnswer(
  range: UsageRange,
  timeZone: string,
  now = Date.now()
): UsageAnswer {
  const rows = usageStore().rowsSince(rowsFrom(now));
  const summary = summarize({
    rows,
    range,
    now,
    timeZone,
    projectOf: projectMapper(),
  });
  const limits = cachedClaudeUsage();
  return {
    ...summary,
    limits,
    scan: usageScanState(),
    pricesAsOf: PRICES_AS_OF,
    ...(accountsOn()
      ? { accounts: accountTotals(rows, range, timeZone, now) }
      : {}),
  };
}

/**
 * The range's totals per AI account (Labs' accounts): each row goes with
 * the account its AgentOS chat is on, by Claude session id; "other" for
 * conversations AgentOS didn't start
 */
export function accountTotals(
  rows: HourRow[],
  range: UsageRange,
  timeZone: string,
  now: number
): UsageAccountTotal[] {
  const db = getDb();
  const byChat = new Map<string, string>();
  for (const s of db
    .prepare(
      `SELECT claude_session_id, ai_account FROM sessions
       WHERE claude_session_id IS NOT NULL`
    )
    .all() as { claude_session_id: string; ai_account: string | null }[])
    byChat.set(s.claude_session_id, s.ai_account || DEFAULT_ACCOUNT_ID);
  const groups = new Map<string, HourRow[]>();
  for (const row of rows) {
    const id = byChat.get(row.chat) ?? "other";
    const list = groups.get(id) ?? [];
    list.push(row);
    groups.set(id, list);
  }
  const labels = new Map(
    accountStore()
      .list()
      .map((a) => [a.id, a.label])
  );
  const out: UsageAccountTotal[] = [];
  for (const [id, list] of groups) {
    const { totals } = summarize({
      rows: list,
      range,
      now,
      timeZone,
      projectOf: () => ({ key: "all", name: "all", projectId: null }),
    });
    if (!totals.tokens && !totals.messages) continue;
    out.push({
      id,
      label: labels.get(id) ?? (id === "other" ? "Other" : id),
      tokens: totals.tokens,
      cost: totals.cost,
      unpriced: totals.unpriced,
      chats: totals.chats,
      messages: totals.messages,
    });
  }
  return out.sort((a, b) => b.tokens - a.tokens);
}
