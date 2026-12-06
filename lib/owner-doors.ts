/**
 * Owner-only terminal and files (Labs flag "ownerDoors", off by default).
 *
 * Chats run on this machine, as AgentOS's own user, and a call from
 * 127.0.0.1 is let through the edge (lib/edge-trust.ts). With the flag on,
 * the doors that hand out the owner's powers ask for the owner's proof
 * (lib/user-proof.ts) instead: the terminal socket, the routes that read or
 * change any path, and the routes that start commands. A chat that names
 * its own session (x-agentos-actor, as the MCP tools send) may still use
 * the file and git routes inside its own folder.
 *
 * The x-agentos-origin header is the caller's own word: its absence never
 * means "the owner". Under the flag, the owner is the proof alone.
 *
 * This file has no Next imports: server.ts uses it for the socket. The
 * routes' wrapper is lib/owner-doors-http.ts. Server only.
 */

import fs from "fs";
import os from "os";
import path from "path";
import type { IncomingMessage } from "http";
import type Database from "better-sqlite3";
import { getFlag } from "./flags";
import { requireUserSocket, type UserProofFailure } from "./user-proof";

/** The flag, failing closed to off only when the flags can't be read */
export function ownerDoorsOn(): boolean {
  try {
    return getFlag("ownerDoors");
  } catch {
    return false;
  }
}

function headersOf(req: Pick<IncomingMessage, "headers">): Headers {
  const h = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    h.set(
      name,
      Array.isArray(value) ? value.join(name === "cookie" ? "; " : ", ") : value
    );
  }
  return h;
}

/**
 * server.ts, for /ws/terminal: null when the socket may open, else why
 * not. Flag off: always null. On: the owner's proof as requireUser asks
 * for it (proof cookie, our own Origin, signed in when sign-in is set up,
 * no agent marker); a handshake with no Origin is refused.
 */
export function terminalSocketRefusal(
  req: Pick<IncomingMessage, "headers">,
  on: boolean = ownerDoorsOn()
): UserProofFailure | null {
  if (!on) return null;
  const proof = requireUserSocket(
    new Request("http://agentos.local/ws/terminal", { headers: headersOf(req) })
  );
  return proof.ok ? null : proof.reason;
}

// --- A chat's own folder ---

/** AgentOS's own folder (flags.json, the database's neighbours, worktrees) */
export function agentOsDir(): string {
  return process.env.AGENT_OS_HOME || path.join(os.homedir(), ".agent-os");
}

const homeDir = () => process.env.HOME || os.homedir();

const expand = (p: string) =>
  p === "~" || p.startsWith("~/") ? homeDir() + p.slice(1) : p;

/**
 * Where a path really is: its links followed. A path not there yet (a file
 * about to be written) is its nearest existing folder's real place plus the
 * rest. null for an empty or relative path
 */
export function realPlace(raw: string): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const expanded = expand(raw.trim());
  if (!path.isAbsolute(expanded)) return null;
  let at = path.resolve(expanded);
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(at), ...rest.reverse());
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return null;
      rest.push(path.basename(at));
      at = parent;
    }
  }
}

/** child is root or inside it (both already real places) */
export function isInside(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * The folders a chat may reach through the file and git routes: its
 * worktree, its own folder and its project's folder, as real places. Never
 * the whole disk or the home folder (a chat started in ~ gets none), and
 * inside AgentOS's own folder only a worktree AgentOS made for it
 */
export function scopeRoots(
  candidates: (string | null | undefined)[]
): string[] {
  const root = path.parse(process.cwd()).root;
  const home = realPlace(homeDir());
  const agentOs = realPlace(agentOsDir());
  const worktrees = agentOs ? path.join(agentOs, "worktrees") : null;
  const out: string[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const real = realPlace(candidate);
    if (!real || real === root || real === home) continue;
    // A folder that holds AgentOS's own would reach its secrets
    if (agentOs && isInside(agentOs, real)) continue;
    if (agentOs && isInside(real, agentOs)) {
      if (!worktrees || !isInside(real, worktrees) || real === worktrees)
        continue;
    }
    if (!out.includes(real)) out.push(real);
  }
  return out;
}

/** Every path is inside one of the roots (and there is at least one path) */
export function allInside(paths: string[], roots: string[]): boolean {
  if (paths.length === 0 || roots.length === 0) return false;
  return paths.every((p) => {
    const real = realPlace(p);
    return !!real && roots.some((root) => isInside(real, root));
  });
}

/** A session's scope roots, from the database */
export function sessionScope(
  db: Database.Database,
  sessionId: string
): string[] {
  const session = db
    .prepare(
      "SELECT working_directory, worktree_path, project_id FROM sessions WHERE id = ?"
    )
    .get(sessionId) as
    | {
        working_directory: string | null;
        worktree_path: string | null;
        project_id: string | null;
      }
    | undefined;
  if (!session) return [];
  const project = session.project_id
    ? (db
        .prepare("SELECT working_directory FROM projects WHERE id = ?")
        .get(session.project_id) as { working_directory: string } | undefined)
    : undefined;
  return scopeRoots([
    session.worktree_path,
    session.working_directory,
    project?.working_directory,
  ]);
}
