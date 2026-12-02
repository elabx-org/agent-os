# AgentOS

A mobile-first web UI for managing AI coding sessions.

[![Discord](https://img.shields.io/badge/Discord-Join%20us-5865F2?logo=discord&logoColor=white)](https://discord.gg/cSjutkCGAh)

https://github.com/user-attachments/assets/0e2e66f7-037e-4739-99ec-608d1840df0a

![AgentOS Screenshot](screenshot-v2.png)

## Installation

### Via npm (Recommended)

If you already have Node.js 20+ installed:

```bash
# Install globally
npm install -g @saadnvd1/agent-os

# Run setup (checks/installs tmux, ripgrep, builds app)
agent-os install

# Start the server
agent-os start
```

### Via curl (Installs everything)

For fresh installs without Node.js:

```bash
curl -fsSL https://raw.githubusercontent.com/saadnvd1/agent-os/main/scripts/install.sh | bash
agent-os start
```

### Desktop App

Download native desktop apps from [Releases](https://github.com/saadnvd1/agent-os/releases):

- macOS (Apple Silicon): `.dmg`
- Linux: `.deb` or `.AppImage`

> **Note:** The desktop app is a native wrapper around the web UI. You still need to install and run AgentOS (via the installer script above) for the backend server. The desktop app just provides a convenient native window instead of using your browser.

> **Don't want to self-host?** Try [AgentOS Cloud](https://runagentos.com) - pre-configured cloud VMs for AI coding.

### Manual Install

```bash
git clone https://github.com/saadnvd1/agent-os
cd agent-os
npm install
npm run dev  # http://localhost:3011
```

### Prerequisites

- Node.js 20+
- tmux
- [ripgrep](https://github.com/BurntSushi/ripgrep) (for code search - auto-installed by installer script, or run `agent-os update`)
- At least one AI CLI: [Claude Code](https://github.com/anthropics/claude-code), [Codex](https://github.com/openai/codex), [OpenCode](https://github.com/anomalyco/opencode), [Gemini CLI](https://github.com/google-gemini/gemini-cli), [Aider](https://aider.chat/), or [Cursor CLI](https://cursor.com/cli)

## Supported Agents

| Agent       | Resume | Fork | Auto-Approve                     |
| ----------- | ------ | ---- | -------------------------------- |
| Claude Code | ✅     | ✅   | `--dangerously-skip-permissions` |
| Codex       | ❌     | ❌   | `--approval-mode full-auto`      |
| OpenCode    | ❌     | ❌   | Config file                      |
| Gemini CLI  | ❌     | ❌   | `--yolomode`                     |
| Aider       | ❌     | ❌   | `--yes`                          |
| Cursor CLI  | ❌     | ❌   | N/A                              |

## Features

- **Mobile-first** - Full functionality from your phone, not a dumbed-down responsive view
- **Multi-pane layout** - Run up to 4 sessions side-by-side
- **Code search** - Fast codebase search with syntax-highlighted results (Cmd+K)
- **Git integration** - Status, diffs, commits, PRs from the UI
- **Git worktrees** - Isolated branches with auto-setup
- **Dev servers** - Start/stop Node.js and Docker servers
- **Session orchestration** - Conductor/worker model via MCP

## CLI Commands

```bash
agent-os run       # Start and open browser
agent-os start     # Start in background
agent-os stop      # Stop server
agent-os status    # Show URLs
agent-os logs      # Tail logs
agent-os mcp       # MCP server for AI agents (below)
agent-os update    # Update to latest
```

## Let Agents Drive Agent-OS

Claude Code, Codex, Gemini CLI or any MCP client can manage Agent-OS for you: "make a project for ~/code/api, start a session on a new branch to add rate limiting, and tell me when it's done".

Agent-OS registers this with Claude Code, Codex and Gemini CLI itself each time it starts (adding it only where it's missing; `AGENTOS_MCP_REGISTER=0` turns that off). By hand:

```bash
claude mcp add -s user agent-os -- agent-os mcp
```

Tools: `list_projects`, `create_project`, `list_sessions`, `start_session`, `send_message`, `read_session`, `wait_for_session`, `answer_prompt`, `interrupt_session`, `stop_session`. Sessions started this way run unattended and show up in the app like any other; open one to watch or take over. A session can't message, answer, interrupt or stop itself. The server talks to Agent-OS on `http://localhost:3011` (`AGENTOS_URL` to change), which needs no sign-in from the same machine.

## Mobile Access

Use [Tailscale](https://tailscale.com) for secure access from your phone:

1. Install Tailscale on your dev machine and phone
2. Sign in with the same account
3. Start AgentOS with `AGENTOS_INSECURE_NO_SIGNIN=1` (see below), or set up sign-in
4. Access `http://100.x.x.x:3011` from your phone

## Who AgentOS Answers To

Anyone who can reach AgentOS can run commands on your machine, so it is careful about who it trusts:

- **No sign-in means this machine only.** With no sign-in set up (no `auth.json` and no `OIDC_*` settings), AgentOS won't start if it would listen on the network. It prints one line saying what to do. Either set up sign-in, set `AGENTOS_BIND=127.0.0.1` to keep it on this machine, or, when something else already keeps strangers out (a reverse proxy that signs people in, or a private network such as Tailscale), set `AGENTOS_INSECURE_NO_SIGNIN=1`.
- **"This machine" means its own name.** Tools on the same machine (the CLI, the MCP server, hooks) are trusted without signing in only when they use `localhost`, `127.0.0.1` or `[::1]`. A web page that points its own name at your machine is not trusted. If a proxy on the same machine reaches a no-sign-in AgentOS by another name, list that name in `AGENTOS_HOSTS=name1,name2`.

| Setting                        | What it does                                                                                                                                                                                                         |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENTOS_BIND`                 | The address AgentOS listens on. `127.0.0.1` keeps it on this machine. A linked machine always uses `127.0.0.1`.                                                                                                      |
| `AGENTOS_INSECURE_NO_SIGNIN=1` | Lets AgentOS listen on the network with no sign-in. Only use it when something in front of AgentOS already keeps strangers out.                                                                                      |
| `AGENTOS_HOSTS`                | More names a no-sign-in AgentOS answers to, besides `localhost`, `127.0.0.1` and `[::1]`.                                                                                                                            |
| `AGENTOS_TRUSTED_PROXIES`      | The addresses of your reverse proxy (for example `172.18.0.0/16,10.0.0.7`). When set, only they may say who signed in (the `Remote-User` header shown in Settings, Machines). When unset, any caller may, as before. |

## Documentation

For configuration and advanced usage, see the [docs](https://www.runagentos.com/docs).

## Related Projects

- **[aTerm](https://github.com/saadnvd1/aTerm)** - A Tauri-based desktop terminal workspace for AI-assisted coding. While AgentOS is a mobile-first web UI, aTerm is a native desktop app with multi-pane layouts optimized for running AI coding agents (Claude Code, Aider, OpenCode) alongside shells, dev servers, and a built-in git panel. Choose AgentOS for mobile access and browser-based workflows, or aTerm for a native desktop terminal experience.

## License

MIT License - Free and open source.

See [LICENSE](LICENSE) for full terms.
