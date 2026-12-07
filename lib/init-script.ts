import { randomBytes } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { WHEEL_BINDINGS } from "./tmux-wheel";
import {
  exportLines,
  sessionBrowserEnv,
  type SessionBrowserEnv,
} from "./browser-helper";

const UUID = /([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

/**
 * The background job a Claude resume may find its conversation in. Claude
 * can move a session to its background agents (`claude agents`); --resume
 * then refuses it and exits, so the tmux closes as it opens. Its job id is
 * the session id's first 8 characters. Null for anything but a plain Claude
 * resume (a fork opens a copy, which --resume allows).
 */
export function backgroundJobId(agentCommand: string): string | null {
  if (!/^claude\s/.test(agentCommand.trim())) return null;
  if (/\s--fork-session\b/.test(agentCommand)) return null;
  const resume = agentCommand.match(/\s--resume\s+(\S+)/);
  const id = resume?.[1].match(UUID);
  return id ? id[1] : null;
}

/** Opens a backgrounded conversation in place of a resume that would refuse it */
export function attachLines(agentCommand: string): string {
  const job = backgroundJobId(agentCommand);
  if (!job) return "";
  // Not a stopped one: \`claude attach\` would start it in the background
  // again, where "Bring back here" (app/api/sessions/[id]/bring-back) took
  // it from
  return `# In Claude's background agents, --resume refuses this conversation:
# open it there instead (no such job, or stopped: carry on and resume it)
JOB_STATE=$(claude agents --json --all 2>/dev/null | tr -d '\\n' | grep -o '"id": *"${job}"[^}]*' | grep -o '"state": *"[a-z]*"')
case "$JOB_STATE" in
  ""|*'"stopped"') ;;
  *) claude attach ${job} 2>/dev/null && exit 0 ;;
esac
`;
}

const shellQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

/**
 * Goes into the session's folder, whatever folder tmux started the pane in.
 * tmux's own -c isn't enough: on macOS (tmux 3.8) a server whose starting
 * folder has since been deleted starts every pane in that dead folder,
 * where Claude refuses to run ("The current directory no longer exists")
 */
export function cdLine(cwd: string | undefined): string {
  const dir = cwd?.replace(/^~(?=\/|$)/, os.homedir());
  if (!dir) return "";
  return `cd -- ${shellQuote(dir)} 2>/dev/null || cd -- "$HOME" 2>/dev/null\n`;
}

/**
 * What tmux runs for a shell session: the user's login shell, in `cwd`
 * (see cdLine)
 */
export function shellIn(cwd: string): string {
  return `${cdLine(cwd).trimEnd()}; exec "\${SHELL:-/bin/sh}" -l`;
}

/**
 * `export NAME='value'` lines for a launch's own environment (Labs' AI
 * accounts: CLAUDE_CONFIG_DIR for a chat on another account); "" for none.
 * Names are checked, values quoted
 */
export function envLines(
  env: Record<string, string> | null | undefined
): string {
  if (!env) return "";
  return Object.entries(env)
    .filter(([name]) => /^[A-Z_][A-Z0-9_]*$/.test(name))
    .map(([name, value]) => `export ${name}=${shellQuote(value)}\n`)
    .join("");
}

/**
 * Generate an init script that shows the AgentOS banner and configures tmux.
 * `env`: exported before anything runs Claude (the background-agent check
 * included), so the whole launch is under that config
 */
export function generateInitScript(
  agentCommand: string,
  browser: SessionBrowserEnv = { env: {}, browser: null, force: false },
  cwd?: string,
  env?: Record<string, string> | null
): string {
  return `#!/bin/bash
# AgentOS Session Init Script
# Auto-generated - do not edit manually

# ANSI Colors (purple theme)
C_RESET=$'\\033[0m'
C_PURPLE=$'\\033[38;5;141m'
C_PURPLE2=$'\\033[38;5;177m'
C_PINK=$'\\033[38;5;213m'
C_MUTED=$'\\033[38;5;245m'

# Configure tmux for scrolling
tmux set-option -g mouse on 2>/dev/null
tmux set-option -sg escape-time 10 2>/dev/null
tmux set-option -g history-limit 50000 2>/dev/null
# A row per wheel event: the page sends one per row of finger or wheel
# travel (components/Terminal/hooks/touch-scroll.ts, wheel.ts), and a wheel
# down at the bottom leaves the scroll-back (lib/tmux-wheel.ts)
${WHEEL_BINDINGS.map((b) => `tmux ${b} 2>/dev/null`).join("\n")}
# No status line: AgentOS's header already names the session, and on a phone
# the keyboard leaves few enough rows
tmux set-option status off 2>/dev/null
# True colour: the page's terminal draws RGB (server.ts sets COLORTERM), so
# tmux passes Claude's diff backgrounds on instead of the nearest 256 colour.
# Read when a client attaches; once per server, not appended every time
tmux show-options -s terminal-features 2>/dev/null | grep -q 'xterm-256color:RGB' || tmux set-option -as terminal-features ',xterm-256color:RGB' 2>/dev/null
tmux bind-key m display-menu -T "Tmux" -x R -y P "Copy Mode" c copy-mode "Paste Buffer" p paste-buffer "" "" "" "Split Horizontal" h "split-window -h" "Split Vertical" v "split-window -v" "" "" "" "Kill Pane" x "confirm-before kill-pane" 2>/dev/null

# Clear and show banner
clear

printf "\\n"
printf "\${C_PURPLE}     _                    _    ___  ____  \${C_RESET}\\n"
printf "\${C_PURPLE}    / \\\\   __ _  ___ _ __ | |_ / _ \\\\/ ___| \${C_RESET}\\n"
printf "\${C_PURPLE2}   / _ \\\\ / _\\\` |/ _ \\\\ '_ \\\\| __| | | \\\\___ \\\\ \${C_RESET}\\n"
printf "\${C_PURPLE2}  / ___ \\\\ (_| |  __/ | | | |_| |_| |___) |\${C_RESET}\\n"
printf "\${C_PINK} /_/   \\\\_\\\\__, |\\\\___|_| |_|\\\\__|\\\\___/|____/ \${C_RESET}\\n"
printf "\${C_PINK}         |___/                            \${C_RESET}\\n"
printf "\\n"
printf "\${C_MUTED}         AI Coding Session Manager\${C_RESET}\\n"
printf "\\n"

# Brief pause to show banner
sleep 0.8

# Ensure ~/.local/bin is in PATH (where claude is installed)
export PATH="$HOME/.local/bin:$PATH"

# Sign-in links CLIs open go to Agent-OS (lib/browser-helper.ts)
${exportLines(browser)}
${envLines(env)}# The session's own folder, then the agent
${cdLine(cwd)}${attachLines(agentCommand)}exec ${agentCommand}
`;
}

/**
 * Writes a launch script to the temp folder and returns its path. The name
 * is random and the file is new (never one already there) and 0700 from the
 * start: on a machine other users share, none of them can guess it ahead and
 * slip their own commands in before tmux runs it.
 */
export function writeLaunchScript(kind: string, content: string): string {
  const scriptPath = path.join(
    os.tmpdir(),
    `agent-os-${kind}-${randomBytes(12).toString("hex")}.sh`
  );
  fs.writeFileSync(scriptPath, content, { mode: 0o700, flag: "wx" });
  return scriptPath;
}

/**
 * Writes a script that opens the user's login shell in `cwd`, for a shell
 * session the page starts by typing a tmux line (where quoting a folder's
 * name can't be trusted); returns what tmux runs
 */
export function writeShellScript(cwd: string): string {
  const scriptPath = writeLaunchScript(
    "shell",
    `#!/bin/bash\n${shellIn(cwd)}\n`
  );
  return `bash ${scriptPath}`;
}

/**
 * Writes the init script for an agent command, started in `cwd`; returns
 * what tmux runs. `env`: see generateInitScript
 */
export function writeInitScript(
  agentCommand: string,
  cwd?: string,
  env?: Record<string, string> | null
): string {
  const scriptPath = writeLaunchScript(
    "init",
    generateInitScript(agentCommand, sessionBrowserEnv(), cwd, env)
  );
  return `bash ${scriptPath}`;
}

/**
 * An AI account's sign-in terminal (Labs' accounts): its config exported,
 * Claude started so the owner can type /login, and the login shell after
 * it, still under that config
 */
export function generateAccountShellScript(
  env: Record<string, string>,
  browser: SessionBrowserEnv,
  cwd: string
): string {
  return `#!/bin/bash
# AgentOS: sign in to an AI account
export PATH="$HOME/.local/bin:$PATH"
${exportLines(browser)}
${envLines(env)}${cdLine(cwd)}printf '\\nSigning in to this account: type /login in Claude.\\n\\n'
claude
exec "\${SHELL:-/bin/sh}" -l
`;
}

/** Writes an account's sign-in terminal script; returns what tmux runs */
export function writeAccountShellScript(
  env: Record<string, string>,
  cwd: string
): string {
  const scriptPath = writeLaunchScript(
    "signin",
    generateAccountShellScript(env, sessionBrowserEnv(), cwd)
  );
  return `bash ${scriptPath}`;
}
