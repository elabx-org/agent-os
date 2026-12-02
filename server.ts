import { createServer } from "http";
import { parse } from "url";
import next from "next";
import { WebSocketServer, WebSocket } from "ws";
import * as pty from "node-pty";
import { exec } from "child_process";
import { readFileSync } from "fs";
import { randomBytes } from "crypto";
import { scheduleStoreSync } from "./lib/store-sync";
import { startPushWatcher } from "./lib/push/watcher";
import { startTickers } from "./lib/tickers";
import { issueUserProof } from "./lib/user-proof";
import { registerMcp } from "./lib/register-mcp";
import { proxyRequest, proxyUpgrade } from "./lib/port-proxy";
import { applyOriginGate, originGateRefusesUpgrade } from "./lib/origin-gate";
import { linkDialIn, linkRequest, linkUpgrade } from "./lib/link/server";
import { isMachineMode, startMachineLink } from "./lib/link/machine";
import { simUpgrade } from "./lib/sim/socket";
import { watchSimFlag } from "./lib/sim/hub-word";
import {
  isPlainShell,
  isTmuxClient,
  leaveKeys,
  parseCmdline,
  parseTpgid,
} from "./lib/pty-foreground";
import { isDarwin, terminalForeground } from "./lib/proc-darwin";
import { typedLine } from "./lib/typed-line";
import { canonicalPath, startDecision } from "./lib/edge-trust";
import {
  authConfig,
  deny,
  handleAuthRoute,
  isAllowed,
  isSameOrigin,
  sessionCookieUpdate,
  watchDeviceSocket,
} from "./lib/auth";

const dev = process.env.NODE_ENV !== "production";
const hostname = "0.0.0.0";
const port = parseInt(process.env.PORT || "3011", 10);

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

// --- PTY Session Manager ---
// Keeps PTY processes alive across WebSocket reconnects so that
// Claude Code (or any long-running CLI) survives network blips.

const PING_INTERVAL_MS = 25_000; // 25s — well under typical 60s proxy timeout
const PONG_TIMEOUT_MS = 10_000; // 10s to respond before we consider it dead
const PTY_GRACE_MS = 300_000; // 5 min grace period after disconnect
const OUTPUT_BUFFER_MAX = 200_000; // ~200KB scrollback buffer per session
const EXEC_MAX_BUFFER = 64 * 1024 * 1024; // a terminal command's output (select mode's whole history)

interface PtySession {
  id: string;
  pty: pty.IPty;
  ws: WebSocket | null;
  buffer: string; // circular output buffer for replay on reconnect
  killTimer: ReturnType<typeof setTimeout> | null;
  alive: boolean; // pong received tracking
  pingInterval: ReturnType<typeof setInterval> | null;
  shellQueue: Promise<unknown>; // shell commands run one after another
  zsh: boolean; // the PTY's shell is zsh (a Mac's default)
  zleStarts: number; // times zsh's line editor started reading (zsh only)
  zleTail: string; // the output's last bytes, for a mark split across chunks
}

const sessions = new Map<string, PtySession>();

function generateId(): string {
  return randomBytes(12).toString("base64url");
}

function appendToBuffer(session: PtySession, data: string): void {
  session.buffer += data;
  if (session.buffer.length > OUTPUT_BUFFER_MAX) {
    // Keep the most recent output
    session.buffer = session.buffer.slice(-OUTPUT_BUFFER_MAX);
  }
}

function detachSession(session: PtySession): void {
  // Stop ping/pong for this session
  if (session.pingInterval) {
    clearInterval(session.pingInterval);
    session.pingInterval = null;
  }

  session.ws = null;

  // Start grace period timer — PTY stays alive for reconnect
  if (!session.killTimer) {
    session.killTimer = setTimeout(() => {
      try { session.pty.kill(); } catch { /* ignore */ }
      sessions.delete(session.id);
    }, PTY_GRACE_MS);
  }
}

const SHELL_LEAVE_MS = 2_000; // for a detached tmux client to exit
const SHELL_WAIT_MS = 3_000; // for a login shell's profile to finish
const ZLE_WAIT_MS = 2_000; // for zsh's line editor to start
// zsh's line editor turns bracketed paste on each time it starts reading
const ZLE_START = "\x1b[?2004h";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// What runs in front of the PTY's shell: the shell itself, or a program
// (tmux, an agent) that typed text would reach instead
function foreground(session: PtySession): {
  shell: boolean;
  args: string[];
  pid: number | null;
} {
  const pid = session.pty.pid;
  try {
    const tpgid = parseTpgid(readFileSync(`/proc/${pid}/stat`, "utf8"));
    if (tpgid === pid) return { shell: true, args: [], pid };
    if (tpgid !== null) {
      const cmdline = readFileSync(`/proc/${tpgid}/cmdline`, "utf8");
      return { shell: false, args: parseCmdline(cmdline), pid: tpgid };
    }
  } catch { /* no /proc: by name */ }
  // macOS has no /proc: ps says the same
  if (isDarwin()) {
    const front = terminalForeground(pid);
    if (front) return front;
  }
  const name = session.pty.process;
  return { shell: isPlainShell(name), args: [name], pid: null };
}

// tmux sizes a window to the client last resized or typed in (window-size
// latest). A terminal that reconnects at the size it had gets no SIGWINCH
// from the kernel, so another client (the closed Duo's narrow one) would
// keep the window its size. Telling the tmux client makes it the latest.
function claimTmuxWindow(session: PtySession) {
  const front = foreground(session);
  if (front.shell || front.pid === null || !isTmuxClient(front.args)) return;
  try {
    process.kill(front.pid, "SIGWINCH");
  } catch { /* gone */ }
}

async function waitForShell(session: PtySession, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (!foreground(session).shell) {
    if (Date.now() > until) return false;
    await sleep(50);
  }
  return true;
}

// zsh takes a Ctrl+C that comes before its line editor runs (while it
// draws the prompt after tmux detaches) as one for the next line, and drops
// that line after its first key: wait for the editor to start reading
async function zshEditing(session: PtySession, after: number): Promise<void> {
  const until = Date.now() + ZLE_WAIT_MS;
  while (session.zleStarts <= after && Date.now() < until) await sleep(20);
}

// A typed line has started its client (tmux, claude attach) for good, not
// an attach that fails over to `tmux new`; or it's back at the prompt, not
// just between its setup commands
async function settle(session: PtySession): Promise<void> {
  const until = Date.now() + SHELL_WAIT_MS;
  let started = false;
  let front = foreground(session);
  let since = Date.now();
  while (Date.now() < until) {
    await sleep(20);
    const now = foreground(session);
    if (now.pid !== front.pid) {
      front = now;
      since = Date.now();
    }
    if (!front.shell) started = true;
    const steady = Date.now() - since;
    if (front.shell) {
      if (started && steady > 300) return;
    } else if (leaveKeys(front.args) && steady > 200) {
      return;
    }
  }
}

// Type a tmux attach or agent launch line, but only at the shell's prompt:
// typed into tmux or a running agent it would be the user's prompt. With
// `leave`, first leave tmux or a shown background agent (switching what
// the terminal shows) and clear a half-typed line. With `clear`, only the
// half-typed line goes: what runs in front stays (an attach after the
// session restarted elsewhere, lib/reattach.ts). Commands queue per PTY,
// so a second can't land in the tmux the first one attached.
function runInShell(
  session: PtySession,
  command: string,
  leave: boolean,
  clear = false
): Promise<boolean> {
  const run = async () => {
    const front = foreground(session);
    const edits = session.zleStarts;
    if (!front.shell) {
      const keys = leaveKeys(front.args);
      if (keys) {
        if (!leave) return false;
        session.pty.write(keys);
        if (!(await waitForShell(session, SHELL_LEAVE_MS))) return false;
      } else if (!(await waitForShell(session, SHELL_WAIT_MS))) {
        return false;
      }
    }
    if (leave || clear) {
      // Only zsh waits (other shells, bash in the container, don't)
      if (session.zsh && !front.shell) await zshEditing(session, edits);
      const cleared = session.zleStarts;
      session.pty.write("\x03");
      // The tty drops input queued behind Ctrl+C
      await sleep(50);
      if (session.zsh) await zshEditing(session, cleared);
      if (!foreground(session).shell) return false;
    }
    // A long line would be cut off by the terminal: it runs from a file
    session.pty.write(typedLine(command) + "\r");
    return true;
  };
  const result = session.shellQueue.then(run).catch(() => false);
  // The next waits until this one runs (or is done): the shell is still in
  // front just after a line is typed, and a second line would land in the
  // tmux the first one starts
  session.shellQueue = result
    .then(async (typed) => {
      if (typed) await settle(session);
    })
    .catch(() => {});
  return result;
}

function attachSession(
  session: PtySession,
  ws: WebSocket,
  reattached = false
): void {
  // Cancel kill timer — client reconnected
  if (session.killTimer) {
    clearTimeout(session.killTimer);
    session.killTimer = null;
  }

  // Detach previous WebSocket if any
  if (session.ws && session.ws !== ws) {
    session.ws.onclose = null;
    session.ws.onerror = null;
    session.ws.onmessage = null;
    try { session.ws.close(); } catch { /* ignore */ }
  }

  session.ws = ws;

  // Send session ID and buffered output
  // reattached=false tells a reconnecting client its old PTY is gone (grace
  // period expired or server restarted), so it must re-run its tmux attach
  ws.send(JSON.stringify({
    type: "session",
    sessionId: session.id,
    buffered: session.buffer,
    reattached,
  }));

  // Start ping/pong heartbeat
  session.alive = true;
  if (session.pingInterval) clearInterval(session.pingInterval);
  session.pingInterval = setInterval(() => {
    if (!session.alive) {
      // No pong received — connection is dead
      ws.terminate();
      return;
    }
    session.alive = false;
    try { ws.ping(); } catch { /* ignore */ }
  }, PING_INTERVAL_MS);

  ws.on("pong", () => {
    session.alive = true;
  });

  // Wire up message handling
  ws.on("message", (message: Buffer) => {
    try {
      const msg = JSON.parse(message.toString());
      switch (msg.type) {
        case "input":
          session.pty.write(msg.data);
          break;
        case "paste":
          // Wrap in bracketed paste markers so tmux/readline/apps
          // know this is pasted text and don't interpret escape chars
          session.pty.write(`\x1b[200~${msg.data}\x1b[201~`);
          break;
        case "resize":
          session.pty.resize(msg.cols, msg.rows);
          claimTmuxWindow(session);
          break;
        case "command":
          // The shell drawer's line (a script's): the same limit applies
          session.pty.write(typedLine(String(msg.data)) + "\r");
          break;
        case "shell-command":
          runInShell(session, String(msg.data), !!msg.leave, !!msg.clear).then((ok) => {
            // A session picked that didn't open: say why in the log
            if (!ok && msg.leave) {
              const front = foreground(session);
              console.log(
                `[pty] ${session.id}: attach not typed, in front: ${front.shell ? "the shell" : front.args[0] || "unknown"}`
              );
            }
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "shell-command-result", id: msg.id, ok }));
            }
          });
          break;
        case "ping":
          // Application-level ping from client
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "pong" }));
          }
          break;
        case "exec":
          if (msg.command && typeof msg.command === "string") {
            // AGENT_OS_TTY names this terminal's tmux client, so commands can
            // target its pane rather than tmux's most recent session
            const env = { ...process.env, AGENT_OS_TTY: (session.pty as { ptsName?: string }).ptsName ?? "" };
            // Select mode captures a long session's whole history: well over
            // exec's 1MB default, which cut it to the oldest part
            exec(msg.command, { timeout: 5000, shell: "/bin/bash", env, maxBuffer: EXEC_MAX_BUFFER }, (err, stdout, stderr) => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({
                  type: "exec-result",
                  id: msg.id,
                  stdout: stdout || "",
                  stderr: stderr || "",
                  error: err ? err.message : null,
                }));
              }
            });
          }
          break;
      }
    } catch (err) {
      console.error("Error parsing message:", err);
    }
  });

  // Only the socket the terminal is on now: a page that reconnects opens
  // its new socket before the old one has finished closing, and the old
  // one's close must not take the terminal from the new one (its output
  // would stop, and the PTY be ended after the grace period)
  const gone = () => {
    if (session.ws === ws) detachSession(session);
  };
  ws.on("close", gone);
  ws.on("error", gone);
}

function createPtySession(ws: WebSocket): PtySession | null {
  try {
    const shell = process.env.SHELL || "/bin/bash";
    const minimalEnv: { [key: string]: string } = {
      PATH: process.env.PATH || "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/config/.npm-global/bin:/config/.local/bin",
      HOME: process.env.HOME || "/config",
      USER: process.env.USER || "abc",
      SHELL: shell,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      LANG: process.env.LANG || "en_US.UTF-8",
    };

    const ptyProcess = pty.spawn(shell, ["-l"], {
      name: "xterm-256color",
      cols: 80,
      rows: 24,
      cwd: process.env.HOME || "/config",
      env: minimalEnv,
    });

    const session: PtySession = {
      id: generateId(),
      pty: ptyProcess,
      ws: null,
      buffer: "",
      killTimer: null,
      alive: true,
      pingInterval: null,
      shellQueue: Promise.resolve(),
      zsh: /(^|\/)zsh$/.test(shell),
      zleStarts: 0,
      zleTail: "",
    };

    // Always buffer PTY output (even during disconnect)
    ptyProcess.onData((data: string) => {
      if (session.zsh) {
        const seen = session.zleTail + data;
        session.zleStarts += seen.split(ZLE_START).length - 1;
        session.zleTail = seen.slice(-(ZLE_START.length - 1));
      }
      appendToBuffer(session, data);
      if (session.ws?.readyState === WebSocket.OPEN) {
        session.ws.send(JSON.stringify({ type: "output", data }));
      }
    });

    ptyProcess.onExit(({ exitCode }) => {
      if (session.ws?.readyState === WebSocket.OPEN) {
        session.ws.send(JSON.stringify({ type: "exit", code: exitCode }));
        session.ws.close();
      }
      if (session.pingInterval) clearInterval(session.pingInterval);
      sessions.delete(session.id);
    });

    sessions.set(session.id, session);
    return session;
  } catch (err) {
    console.error("Failed to spawn pty:", err);
    return null;
  }
}

// --- Server setup ---

// Fail at startup, not on the first request, when sign-in is half-configured
const signIn = !!authConfig();

// A linked machine is reached through its hub only: loopback, nothing on the network
const bind = process.env.AGENTOS_BIND || (isMachineMode() ? "127.0.0.1" : undefined);

// Never on the network with no sign-in: anyone reaching it could run commands
const decision = startDecision({
  bind,
  port,
  signIn,
  allowOpen: process.env.AGENTOS_INSECURE_NO_SIGNIN === "1",
});
if (!decision.start) {
  console.error(decision.message);
  process.exit(1);
}
if (decision.warning) console.warn(decision.warning);

app.prepare().then(() => {
  const server = createServer(async (req, res) => {
    try {
      const parsedUrl = parse(req.url!, true);
      const url = new URL(req.url!, "http://localhost");
      if (await proxyRequest(req, res, url, "host")) return;
      // Every check below and the routing must see the same path
      if (canonicalPath(req.url) === null) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Bad request path");
        return;
      }
      if (applyOriginGate(req, res)) return;
      if (await handleAuthRoute(req, res, url)) return;
      if (!isAllowed(req, url.pathname)) {
        deny(req, res);
        return;
      }
      // Headed to a linked machine: it answers, not this server
      if (linkRequest(req, res, url)) return;
      if (await proxyRequest(req, res, url, "path")) return;
      // A cookie from before signed-in devices gets its device's id
      const updated = sessionCookieUpdate(req);
      if (updated) res.setHeader("Set-Cookie", updated);
      issueUserProof(req, res);
      await handle(req, res, parsedUrl);
    } catch (err) {
      console.error("Error occurred handling", req.url, err);
      res.statusCode = 500;
      res.end("internal server error");
    }
  });

  const terminalWss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (request, socket, head) => {
    // Signing a device out closes its sockets (lib/devices.ts)
    watchDeviceSocket(request, socket);
    if (proxyUpgrade(request, socket, head, "host")) return;
    // The sign-in check, the origin gate, the link and the terminal match
    // must all see the path routing sees: "/auth/../m/<id>/ws/terminal" is
    // refused, not checked as public and then forwarded to a machine
    const pathname = canonicalPath(request.url);
    if (pathname === null) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (proxyUpgrade(request, socket, head, "path")) return;
    // A linked machine dialing in proves itself with its own key, not a cookie
    if (linkDialIn(request, socket, head, pathname)) return;
    // A terminal runs commands: signed in, and only from our own pages
    if (!isAllowed(request, pathname) || !isSameOrigin(request) || originGateRefusesUpgrade(request)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    // A socket headed to a linked machine
    if (linkUpgrade(request, socket, head)) return;

    // The iOS Simulator's live picture, for the owner's page only (lib/sim/socket.ts)
    if (pathname === "/ws/sim") {
      simUpgrade(request, socket, head);
      return;
    }

    if (pathname === "/ws/terminal") {
      terminalWss.handleUpgrade(request, socket, head, (ws) => {
        // Pass query params through emit
        terminalWss.emit("connection", ws, request);
      });
    }
    // Let HMR and other WebSocket connections pass through to Next.js
  });

  terminalWss.on("connection", (ws: WebSocket, request: import("http").IncomingMessage) => {
    const parsed = parse(request.url || "", true);
    const requestedSessionId = parsed.query.sessionId as string | undefined;

    // Try to reattach to an existing session
    if (requestedSessionId) {
      const existing = sessions.get(requestedSessionId);
      if (existing) {
        attachSession(existing, ws, true);
        return;
      }
    }

    // Create new PTY session
    const session = createPtySession(ws);
    if (!session) {
      ws.send(JSON.stringify({ type: "error", message: "Failed to start terminal" }));
      ws.close();
      return;
    }

    attachSession(session, ws);
  });

  server.listen(port, bind, () => {
    console.log(`> AgentOS ready on http://${bind ?? hostname}:${port}`);
    startMachineLink(port);
    // Labs' iOS Simulator saved: a hub tells its linked Macs, and this
    // computer's own pages close when it went off (a callback, no ticker)
    watchSimFlag();
    scheduleStoreSync();
    startPushWatcher();
    startTickers();
    registerMcp(port).catch(() => {});
  });
});
