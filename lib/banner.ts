// AgentOS session initialization
// Writes an init script that shows the banner, configures tmux, then runs the agent

import { cdLine, envLines, writeLaunchScript } from "./init-script";

/**
 * Generate an init script that shows the AgentOS banner and configures tmux
 */
function generateInitScript(
  agentCommand: string,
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
C_BOLD=$'\\033[1m'

# No tmux status line: AgentOS's header already names the session, and on a
# phone the keyboard leaves few enough rows
tmux set-option status off 2>/dev/null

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

# The session's own folder, then the agent
${envLines(env)}${cdLine(cwd)}exec ${agentCommand}
`;
}

/**
 * Write init script to temp file and return the command to run it. `env`:
 * exported first (Labs' AI accounts: CLAUDE_CONFIG_DIR)
 */
export function wrapWithBanner(
  agentCommand: string,
  cwd?: string,
  env?: Record<string, string> | null
): string {
  const scriptContent = generateInitScript(agentCommand, cwd, env);
  const scriptPath = writeLaunchScript("init", scriptContent);

  // Return command that runs the script
  return `bash ${scriptPath}`;
}

/**
 * Returns just the banner string (for display elsewhere)
 */
export function getBanner(): string {
  return `
     _                    _    ___  ____
    / \\   __ _  ___ _ __ | |_ / _ \\/ ___|
   / _ \\ / _\` |/ _ \\ '_ \\| __| | | \\___ \\
  / ___ \\ (_| |  __/ | | | |_| |_| |___) |
 /_/   \\_\\__, |\\___|_| |_|\\__|\\___/|____/
         |___/

         AI Coding Session Manager
`;
}
