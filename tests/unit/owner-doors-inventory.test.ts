/**
 * No new door appears silently: every route file that itself runs a
 * command (exec, spawn and kin) or writes or removes files (fs.write*,
 * fs.rm* and kin) must check its caller, or be on the list below with the
 * reason it doesn't need to. And the routes Labs' "Owner-only terminal and
 * files" closed stay behind ownerDoor (lib/owner-doors-http.ts).
 *
 * Static: it reads the route files' text. A command run inside a lib
 * function the route calls isn't seen here; the routes that do that today
 * are on the second list.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const API = path.join(process.cwd(), "app", "api");

function routes(dir = API): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...routes(full));
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

const name = (file: string) =>
  path.relative(API, path.dirname(file)).split(path.sep).join("/");

/** A command run or a file written or removed, called in the file itself */
const DOOR =
  /(?<![\w.])(exec|execSync|execFile|execFileSync|spawn|spawnSync|execAsync|execFileAsync|writeFileSync|writeFile|appendFileSync|appendFile|rmSync|rm|unlinkSync|unlink|rmdirSync|copyFileSync|renameSync)\s*\(|\bfs(?:\.promises)?\.(write\w*|rm\w*|unlink\w*|append\w*|copyFile\w*|rename\w*)\s*\(/;

/** A check of who is calling (owner's proof, a chat's own session, a link) */
const GUARD =
  /\b(ownerDoor|requireUser|requireUserPage|ownerOnly|userOnly|ownerWrite|ownerRead|ownerReadRefusal|isUserPageRequest|commandCaller|pipelineCaller|requester|phoneCaller|notFromHub|\w+Guard)\s*\(/;

/** Doors with no caller check, each with why that's fine */
const ALLOWED: Record<string, string> = {
  "cli-status": "runs `which` for the registry's fixed CLI names only",
  "client-log":
    "appends the page's log lines to AgentOS's own fixed log file, no path from the request",
  plugins: "runs `claude plugin list` with fixed arguments, read-only",
  "sessions/[id]/bring-back":
    "tmux and Claude's own job stop for that session id only (MCP-era session control)",
  "sessions/[id]/claude-session":
    "reads that session's tmux environment, fixed command",
  "sessions/[id]/interrupt":
    "sends Ctrl+C to that session's tmux (the MCP's interrupt_session)",
  "sessions/[id]/last-message":
    "moves that session's tmux copy mode, no text typed",
  "sessions/[id]/preview":
    "captures that session's pane (the MCP's read_session)",
  "sessions/[id]/screen": "captures that session's pane, read-only",
  "sessions/[id]/stop": "ends that session's tmux (the MCP's stop_session)",
  "sessions/status": "lists tmux sessions, fixed command, read-only",
  "tmux-sessions": "lists tmux sessions, fixed command, read-only",
};

/**
 * Routes whose command or file access sits in a lib function: closed by
 * ownerDoor under the flag (each must keep calling it)
 */
const CLOSED = [
  "background-agents",
  "cli-install",
  "code-search",
  "dev-servers",
  "dev-servers/[id]",
  "dev-servers/[id]/restart",
  "dev-servers/[id]/stop",
  "files",
  "files/content",
  "files/copy",
  "files/image",
  "files/suggest",
  "files/upload-temp",
  "git/check",
  "git/checkout",
  "git/commit",
  "git/commit-message",
  "git/discard",
  "git/fetch",
  "git/file-content",
  "git/history",
  "git/history/[hash]",
  "git/history/[hash]/diff",
  "git/multi-status",
  "git/pr",
  "git/pr/[number]",
  "git/pr/[number]/comments",
  "git/pr/[number]/diff",
  "git/pull",
  "git/push",
  "git/stage",
  "git/stash",
  "git/stash/[index]",
  "git/status",
  "git/sync",
  "git/unstage",
  "projects/[id]/dev-servers",
  "projects/[id]/dev-servers/[dsId]",
  "sessions/init-script",
];

test("every route that runs a command or writes files checks its caller", () => {
  const unguarded: string[] = [];
  for (const file of routes()) {
    const src = fs.readFileSync(file, "utf8");
    const door = src.match(DOOR);
    if (!door || GUARD.test(src)) continue;
    const route = name(file);
    if (ALLOWED[route]) continue;
    unguarded.push(`${route} (${door[0].trim()})`);
  }
  assert.deepEqual(
    unguarded,
    [],
    "New doors with no caller check. Guard them (ownerDoor, requireUser...) " +
      "or add them to ALLOWED with the reason they're safe"
  );
});

test("the allow list has no stale entries", () => {
  const present = new Set(routes().map(name));
  for (const route of Object.keys(ALLOWED)) {
    assert.ok(present.has(route), `${route} is gone: drop it from ALLOWED`);
    const src = fs.readFileSync(path.join(API, route, "route.ts"), "utf8");
    assert.ok(DOOR.test(src), `${route} no longer runs anything: drop it`);
    assert.ok(!GUARD.test(src), `${route} checks its caller now: drop it`);
  }
});

test("the routes Labs' owner-only switch closed stay behind ownerDoor", () => {
  for (const route of CLOSED) {
    const src = fs.readFileSync(path.join(API, route, "route.ts"), "utf8");
    assert.match(src, /ownerDoor\(/, `${route} lost its ownerDoor`);
  }
});
