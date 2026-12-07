/**
 * Claude Code's background agents: sessions started with `claude --bg`,
 * which run without a terminal and are managed with `claude agents`,
 * `logs`, `attach`, `stop` and `rm`. AgentOS drives the CLI rather than
 * reading its state files, so it sees the same list `claude agents` does.
 */

import fs from "fs";
import os from "os";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
// Relative imports: the push watcher loads this in server.ts too
import {
  readTranscript,
  sessionMetaDirs,
  type ChatItem,
} from "./claude-transcript";
import { getDb } from "./db";

const execFileAsync = promisify(execFile);

export interface BackgroundAgent {
  /** The short id `claude attach`, `logs`, `stop` and `rm` take */
  id: string;
  name: string;
  cwd: string;
  /** As the CLI says it: working, blocked (waiting on you), done, … */
  state: string;
  sessionId: string;
  startedAt: number;
  /**
   * The AgentOS session this is, when it began in one and was sent to the
   * background (parked): lists show it as that session, not twice
   */
  agentOsSessionId?: string;
}

// Never a leading "-": it would reach the CLI as a flag
const AGENT_ID = /^\w[\w-]*$/;

export function isAgentId(id: string): boolean {
  return AGENT_ID.test(id);
}

function claudePath(): string {
  const home = process.env.HOME || os.homedir();
  for (const p of [
    path.join(home, ".local/bin/claude"),
    "/usr/local/bin/claude",
    "/usr/bin/claude",
  ]) {
    if (fs.existsSync(p)) return p;
  }
  return "claude";
}

async function claude(args: string[], cwd?: string) {
  return execFileAsync(claudePath(), args, {
    cwd,
    timeout: 30_000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1" },
  });
}

export async function listBackgroundAgents(): Promise<BackgroundAgent[]> {
  const { stdout } = await claude(["agents", "--json", "--all"]);
  const all = JSON.parse(stdout) as Record<string, unknown>[];
  return all
    .filter((a) => a.kind === "background" && typeof a.id === "string")
    .map((a) => ({
      id: a.id as string,
      name: typeof a.name === "string" ? a.name : (a.id as string),
      cwd: typeof a.cwd === "string" ? a.cwd : "",
      state: typeof a.state === "string" ? a.state : "unknown",
      sessionId: typeof a.sessionId === "string" ? a.sessionId : "",
      startedAt: typeof a.startedAt === "number" ? a.startedAt : 0,
    }))
    .sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * Background jobs that a tmux pane's Claude Code was parked into, by job id:
 * the pane's process records `parkedJobId` in ~/.claude/sessions/<pid>.json
 */
export async function parkedJobPanes(): Promise<Map<string, string>> {
  const panes = new Map<string, string>();
  try {
    const { stdout } = await execFileAsync("tmux", [
      "list-panes",
      "-a",
      "-F",
      "#{pane_pid} #{session_name}",
    ]);
    for (const line of stdout.trim().split("\n")) {
      const [pid, name] = line.split(" ");
      if (pid && name) panes.set(pid, name);
    }
  } catch {
    return new Map();
  }
  // Claude's own config, then each AI account's (Labs' accounts): a pane's
  // Claude records itself in the one it runs under
  const dirs = sessionMetaDirs().map((config) => path.join(config, "sessions"));
  const parked = new Map<string, string>();
  for (const [pid, name] of panes) {
    for (const dir of dirs) {
      try {
        const meta = JSON.parse(
          fs.readFileSync(path.join(dir, `${pid}.json`), "utf8")
        );
        if (typeof meta.parkedJobId === "string")
          parked.set(meta.parkedJobId, name);
        break;
      } catch {
        // Not Claude Code, or no record here
      }
    }
  }
  return parked;
}

/** How long one `claude agents` answer serves every caller */
const CACHE_MS = 4000;

// On globalThis: the watcher (server.ts) and the API routes (Next's bundle)
// load separate copies of this module but should share one call
const cache = globalThis as unknown as {
  __agentosBgAgents?: { promise: Promise<BackgroundAgent[]>; at: number };
};

/** The agents with parked ones marked as their AgentOS session */
async function listWithParked(): Promise<BackgroundAgent[]> {
  const [agents, parked] = await Promise.all([
    listBackgroundAgents(),
    parkedJobPanes(),
  ]);
  const rows = getDb()
    .prepare(
      "SELECT id, tmux_name, claude_session_id FROM sessions WHERE tmux_name IS NOT NULL OR claude_session_id IS NOT NULL"
    )
    .all() as {
    id: string;
    tmux_name: string | null;
    claude_session_id: string | null;
  }[];
  const byTmux = new Map(
    rows.filter((s) => s.tmux_name).map((s) => [s.tmux_name, s.id])
  );
  // Its conversation too: the pane that parked it may have closed since
  const byConversation = new Map(
    rows
      .filter((s) => s.claude_session_id)
      .map((s) => [s.claude_session_id, s.id])
  );
  for (const agent of agents) {
    const pane = parked.get(agent.id);
    const sessionId =
      (pane ? byTmux.get(pane) : undefined) ??
      (agent.sessionId ? byConversation.get(agent.sessionId) : undefined);
    if (sessionId) agent.agentOsSessionId = sessionId;
  }
  return agents;
}

/**
 * The list, at most `maxAgeMs` old: one `claude agents` call serves every
 * open page and the push watcher. A call still running is joined, not
 * repeated; a failed one isn't kept.
 */
export async function cachedBackgroundAgents(
  maxAgeMs = CACHE_MS
): Promise<BackgroundAgent[]> {
  const hit = cache.__agentosBgAgents;
  if (!hit || (hit.at && Date.now() - hit.at > maxAgeMs)) {
    const entry = { promise: listWithParked(), at: 0 };
    cache.__agentosBgAgents = entry;
    entry.promise.then(
      () => (entry.at = Date.now()),
      () => {
        if (cache.__agentosBgAgents === entry) delete cache.__agentosBgAgents;
      }
    );
  }
  // Copies, so a caller can't change what the next one gets
  const agents = await cache.__agentosBgAgents!.promise;
  return agents.map((a) => ({ ...a }));
}

/** After starting or stopping one, the next list asks the CLI again */
function forgetBackgroundAgents() {
  delete cache.__agentosBgAgents;
}

/** Starts `claude --bg` in `cwd` with the prompt; returns what it printed */
export async function startBackgroundAgent(opts: {
  cwd: string;
  prompt: string;
  model?: string;
}): Promise<string> {
  const args = ["--bg"];
  if (opts.model) args.push("--model", opts.model);
  args.push("--", opts.prompt);
  const { stdout, stderr } = await claude(args, opts.cwd);
  forgetBackgroundAgents();
  return (stdout + stderr).trim();
}

/** The agent's recent terminal output, cursor moves turned into spacing */
export async function backgroundAgentLogs(id: string): Promise<string> {
  const { stdout } = await claude(["logs", id]);
  return stdout
    .replace(/\x1b\[\d*C/g, " ")
    .replace(/\x1b\[\d*(;\d*)?[BEHf]/g, "\n")
    .replace(/\x1b(\[[\d;?]*[A-Za-z]|\][^\x07]*\x07|.)/g, "")
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
}

const MAX_CONVERSATION_ITEMS = 40;

/** Where its conversation is written, or null before it has written one */
function agentTranscript(agent: BackgroundAgent): string | null {
  if (!/^[0-9a-f-]{36}$/.test(agent.sessionId)) return null;
  const projects = path.join(
    process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"),
    "projects"
  );
  const name = `${agent.sessionId}.jsonl`;
  const file = path.join(
    projects,
    agent.cwd.replace(/[^a-zA-Z0-9]/g, "-"),
    name
  );
  if (fs.existsSync(file)) return file;
  // Agents in a worktree of their own write under that folder instead
  const dir = fs
    .readdirSync(projects)
    .find((d) => fs.existsSync(path.join(projects, d, name)));
  return dir ? path.join(projects, dir, name) : null;
}

/** Per agent: the transcript's size and time when last read, and its key */
const promptKeys = new Map<
  string,
  { file: string; mtimeMs: number; size: number; key: string | null }
>();

/**
 * Which request a blocked agent is waiting on: the id of the last tool call
 * in its conversation. Read again only when the file changed; null when
 * there is nothing to read
 */
export function backgroundAgentPromptKey(
  agent: BackgroundAgent
): string | null {
  try {
    const memo = promptKeys.get(agent.id);
    const file = memo?.file ?? agentTranscript(agent);
    if (!file) return null;
    const stat = fs.statSync(file);
    if (memo && memo.mtimeMs === stat.mtimeMs && memo.size === stat.size)
      return memo.key;
    const items = backgroundAgentConversation(agent, file) ?? [];
    let key: string | null = null;
    for (let i = items.length - 1; i >= 0 && key === null; i--) {
      const item = items[i];
      if (item.kind === "tool" && item.id) key = item.id;
    }
    // Only the agents still around are kept
    if (promptKeys.size > 200) promptKeys.clear();
    promptKeys.set(agent.id, {
      file,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      key,
    });
    return key;
  } catch {
    promptKeys.delete(agent.id);
    return null;
  }
}

/** The latest of its conversation, or null before it has written one */
export function backgroundAgentConversation(
  agent: BackgroundAgent,
  known?: string
): ChatItem[] | null {
  const file = known ?? agentTranscript(agent);
  if (!file) return null;
  const { items } = readTranscript(file, agent.sessionId, agent.cwd);
  return items
    .filter((item) => item.kind !== "result")
    .slice(-MAX_CONVERSATION_ITEMS);
}

/** Stops it, keeping the conversation; `remove` deletes it (`claude rm`) */
export async function stopBackgroundAgent(
  id: string,
  remove: boolean
): Promise<string> {
  try {
    const { stdout, stderr } = await claude([remove ? "rm" : "stop", id]);
    return (stdout + stderr).trim();
  } finally {
    forgetBackgroundAgents();
  }
}
