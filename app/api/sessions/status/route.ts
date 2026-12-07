import { NextResponse } from "next/server";
import { exec } from "child_process";
import { promisify } from "util";
import * as fs from "fs";
import * as path from "path";
import { statusDetector, type SessionStatus } from "@/lib/status-detector";
import type { AgentType } from "@/lib/providers";
import {
  getManagedSessionPattern,
  getProviderIdFromSessionName,
  getSessionIdFromName,
} from "@/lib/providers/registry";
import { getDb } from "@/lib/db";
import { projectDirFor, readClaudeSessionMeta } from "@/lib/claude-transcript";
import { claudeDirForTmux } from "@/lib/ai-accounts/server";

const execAsync = promisify(exec);

interface SessionStatusResponse {
  sessionName: string;
  status: SessionStatus;
  lastLine?: string;
  /** The last few non-empty lines, for what Claude is doing */
  recentLines?: string[];
  claudeSessionId?: string | null;
  agentType?: AgentType;
  /** When its tmux session began, in seconds (lib/reattach.ts) */
  started?: number;
}

/** Each tmux session, and when it began (a restart begins a new one) */
async function getTmuxSessions(): Promise<Map<string, number | undefined>> {
  const found = new Map<string, number | undefined>();
  try {
    const { stdout } = await execAsync(
      "tmux list-sessions -F '#{session_created} #{session_name}' 2>/dev/null || true"
    );
    for (const line of stdout.trim().split("\n").filter(Boolean)) {
      const at = line.indexOf(" ");
      const started = Number(line.slice(0, at));
      found.set(
        line.slice(at + 1),
        Number.isFinite(started) && started > 0 ? started : undefined
      );
    }
  } catch {
    /* no tmux server */
  }
  return found;
}

async function getTmuxSessionCwd(sessionName: string): Promise<string | null> {
  try {
    const { stdout } = await execAsync(
      `tmux display-message -t "${sessionName}" -p "#{pane_current_path}" 2>/dev/null || echo ""`
    );
    const cwd = stdout.trim();
    return cwd || null;
  } catch {
    return null;
  }
}

// Get Claude session ID from tmux environment variable
async function getClaudeSessionIdFromEnv(
  sessionName: string
): Promise<string | null> {
  try {
    const { stdout } = await execAsync(
      `tmux show-environment -t "${sessionName}" CLAUDE_SESSION_ID 2>/dev/null || echo ""`
    );
    const line = stdout.trim();
    if (line.startsWith("CLAUDE_SESSION_ID=")) {
      const sessionId = line.replace("CLAUDE_SESSION_ID=", "");
      if (sessionId && sessionId !== "null") {
        return sessionId;
      }
    }
    return null;
  } catch {
    return null;
  }
}

// Get Claude session ID by looking at session files on disk. `claudeDir`:
// the chat's config folder (its AI account's, Labs' accounts), whose
// .claude.json is its own; projects/ is shared between accounts
function getClaudeSessionIdFromFiles(
  projectPath: string,
  claudeDir: string
): string | null {
  const projectDirName = projectDirFor(projectPath);
  const projectDir = path.join(claudeDir, "projects", projectDirName);

  if (!fs.existsSync(projectDir)) {
    return null;
  }

  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/;

  try {
    const files = fs.readdirSync(projectDir);
    let mostRecent: string | null = null;
    let mostRecentTime = 0;

    for (const file of files) {
      if (file.startsWith("agent-")) continue;
      if (!uuidPattern.test(file)) continue;

      const filePath = path.join(projectDir, file);
      const stat = fs.statSync(filePath);

      if (stat.mtimeMs > mostRecentTime) {
        mostRecentTime = stat.mtimeMs;
        mostRecent = file.replace(".jsonl", "");
      }
    }

    if (mostRecent && Date.now() - mostRecentTime < 5 * 60 * 1000) {
      return mostRecent;
    }

    const configFile = path.join(claudeDir, ".claude.json");
    if (fs.existsSync(configFile)) {
      try {
        const config = JSON.parse(fs.readFileSync(configFile, "utf-8"));
        if (config.projects?.[projectPath]?.lastSessionId) {
          return config.projects[projectPath].lastSessionId;
        }
      } catch {
        // Ignore config parse errors
      }
    }

    return null;
  } catch {
    return null;
  }
}

async function getClaudeSessionId(sessionName: string): Promise<string | null> {
  const envId = await getClaudeSessionIdFromEnv(sessionName);
  if (envId) {
    return envId;
  }

  // What the pane's own Claude says (by its pid) before the folder's newest
  // transcript, which may be another session's in the same folder
  const configDir = claudeDirForTmux(sessionName);
  const meta = await readClaudeSessionMeta(sessionName, configDir);
  if (meta) return meta.sessionId;

  const cwd = await getTmuxSessionCwd(sessionName);
  if (cwd) {
    return getClaudeSessionIdFromFiles(cwd, configDir);
  }

  return null;
}

// The tool line sits above Claude's spinner, input box and footer
const RECENT_LINES = 16;

async function getRecentLines(sessionName: string): Promise<string[]> {
  try {
    const { stdout } = await execAsync(
      `tmux capture-pane -t "${sessionName}" -p -S -5 2>/dev/null || echo ""`
    );
    return stdout
      .split("\n")
      .map((line) => line.trimEnd())
      .filter((line) => line.trim())
      .slice(-RECENT_LINES);
  } catch {
    return [];
  }
}

// UUID pattern for agent-os managed sessions (derived from registry)
const UUID_PATTERN = getManagedSessionPattern();

// Track previous statuses to detect changes
const previousStatuses = new Map<string, SessionStatus>();

function getAgentTypeFromSessionName(sessionName: string): AgentType {
  return getProviderIdFromSessionName(sessionName) || "claude";
}

export async function GET() {
  try {
    const tmuxSessions = await getTmuxSessions();

    // Get status for agent-os managed sessions
    const managedSessions = [...tmuxSessions.keys()].filter((s) =>
      UUID_PATTERN.test(s)
    );

    // Use the new status detector
    const statusMap: Record<string, SessionStatusResponse> = {};

    const db = getDb();
    const sessionsToUpdate: string[] = [];

    // Process all sessions in parallel for speed
    const sessionPromises = managedSessions.map(async (sessionName) => {
      const [status, claudeSessionId, recentLines] = await Promise.all([
        statusDetector.getStatus(sessionName),
        getClaudeSessionId(sessionName),
        getRecentLines(sessionName),
      ]);
      const id = getSessionIdFromName(sessionName);
      const agentType = getAgentTypeFromSessionName(sessionName);

      return {
        sessionName,
        id,
        status,
        claudeSessionId,
        recentLines,
        agentType,
      };
    });

    const results = await Promise.all(sessionPromises);

    for (const {
      sessionName,
      id,
      status,
      claudeSessionId,
      recentLines,
      agentType,
    } of results) {
      // Track status changes - update DB when session becomes active
      const prevStatus = previousStatuses.get(id);
      if (status === "running" || status === "waiting") {
        if (prevStatus !== status) {
          sessionsToUpdate.push(id);
        }
      }
      previousStatuses.set(id, status);

      statusMap[id] = {
        sessionName,
        status,
        lastLine: recentLines.at(-1)?.trim() ?? "",
        recentLines,
        claudeSessionId,
        agentType,
        started: tmuxSessions.get(sessionName),
      };
    }

    // Batch update sessions and claude_session_id in a single transaction
    const updateStatusStmt = db.prepare(
      "UPDATE sessions SET updated_at = datetime('now') WHERE id = ?"
    );
    const updateClaudeIdStmt = db.prepare(
      "UPDATE sessions SET claude_session_id = ? WHERE id = ? AND paused_at IS NULL AND (claude_session_id IS NULL OR claude_session_id != ?)"
    );

    for (const id of sessionsToUpdate) {
      updateStatusStmt.run(id);
    }

    // Update claude_session_id directly here instead of requiring separate API calls
    // Claude sessions only: a Codex/Gemini session in the same folder (a
    // handoff's successor) would otherwise take a Claude conversation's id
    for (const { id, claudeSessionId, agentType } of results) {
      if (claudeSessionId && agentType === "claude") {
        updateClaudeIdStmt.run(claudeSessionId, id, claudeSessionId);
      }
    }

    // Cleanup old trackers
    statusDetector.cleanup();

    return NextResponse.json({ statuses: statusMap });
  } catch (error) {
    console.error("Error getting session statuses:", error);
    return NextResponse.json({ statuses: {} });
  }
}
