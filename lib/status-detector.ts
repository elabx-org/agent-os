/**
 * Session Status Detection System
 *
 * States:
 * - "running" (GREEN): Sustained activity within cooldown period
 * - "waiting" (YELLOW): Cooldown expired, NOT acknowledged (needs attention)
 * - "idle" (GRAY): Cooldown expired, acknowledged (user saw it)
 * - "dead": Session doesn't exist
 *
 * Detection Strategy:
 * 1. Busy indicators + recent activity (highest priority - actively working)
 * 2. Waiting patterns - user input needed
 * 3. Spike detection - activity timestamp changes (2+ in 1s = sustained)
 * 4. Cooldown - 2s grace period after activity stops
 */

import { exec } from "child_process";
import { promisify } from "util";
import {
  keyOfText,
  parsePermissionPrompt,
  promptText,
  samePromptText,
  type PermissionPrompt,
} from "./permission-prompt";
import { parseAskScreen } from "./ask-screen";
import { resumeIfSuspended } from "./suspended";

const execAsync = promisify(exec);

// Configuration constants
const CONFIG = {
  ACTIVITY_COOLDOWN_MS: 2000, // Grace period after activity
  SPIKE_WINDOW_MS: 1000, // Window to detect sustained activity
  SUSTAINED_THRESHOLD: 2, // Changes needed to confirm activity
  CACHE_VALIDITY_MS: 2000, // How long tmux cache is valid
  RECENT_ACTIVITY_MS: 120000, // Window for "recent" activity (2 min, tmux updates slowly)
} as const;

// Detection patterns
const BUSY_INDICATORS = [
  "esc to interrupt",
  "(esc to interrupt)",
  "· esc to interrupt",
];

/** "Waiting for 1 dynamic workflow to finish", "… 2 background agents …" */
const BACKGROUND_WAIT = /waiting for \d+ [\w -]{1,40} to finish/i;

const SPINNER_CHARS = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const WHIMSICAL_WORDS = [
  "accomplishing",
  "actioning",
  "actualizing",
  "baking",
  "booping",
  "brewing",
  "calculating",
  "cerebrating",
  "channelling",
  "churning",
  "clauding",
  "coalescing",
  "cogitating",
  "combobulating",
  "computing",
  "concocting",
  "conjuring",
  "considering",
  "contemplating",
  "cooking",
  "crafting",
  "creating",
  "crunching",
  "deciphering",
  "deliberating",
  "determining",
  "discombobulating",
  "divining",
  "doing",
  "effecting",
  "elucidating",
  "enchanting",
  "envisioning",
  "finagling",
  "flibbertigibbeting",
  "forging",
  "forming",
  "frolicking",
  "generating",
  "germinating",
  "hatching",
  "herding",
  "honking",
  "hustling",
  "ideating",
  "imagining",
  "incubating",
  "inferring",
  "jiving",
  "manifesting",
  "marinating",
  "meandering",
  "moseying",
  "mulling",
  "mustering",
  "musing",
  "noodling",
  "percolating",
  "perusing",
  "philosophising",
  "pondering",
  "pontificating",
  "processing",
  "puttering",
  "puzzling",
  "reticulating",
  "ruminating",
  "scheming",
  "schlepping",
  "shimmying",
  "shucking",
  "simmering",
  "smooshing",
  "spelunking",
  "spinning",
  "stewing",
  "sussing",
  "synthesizing",
  "thinking",
  "tinkering",
  "transmuting",
  "unfurling",
  "unravelling",
  "vibing",
  "wandering",
  "whirring",
  "wibbling",
  "wizarding",
  "working",
  "wrangling",
];

const WAITING_PATTERNS = [
  /\[Y\/n\]/i,
  /\[y\/N\]/i,
  /Allow\?/i,
  /Approve\?/i,
  /Continue\?/i,
  /Press Enter to/i,
  /waiting for input/i,
  /\(yes\/no\)/i,
  /Do you want to/i,
  /Enter to confirm.*Esc to cancel/i,
  />\s*1\.\s*Yes/,
  /Yes, allow all/i,
  /allow all edits/i,
  /allow all commands/i,
];

/**
 * The activity time first, then a space, then the name. Never a tab: tmux
 * 3.5+ run without a UTF-8 locale (a launchd service on macOS) prints
 * control characters as "_", which read every session as gone
 */
export const SESSION_LIST_FORMAT = "#{session_activity} #{session_name}";

/** tmux's session list in SESSION_LIST_FORMAT: name -> last activity */
export function parseSessionList(stdout: string): Map<string, number> {
  const sessions = new Map<string, number>();
  for (const line of stdout.split("\n")) {
    const at = line.indexOf(" ");
    if (at <= 0) continue;
    const name = line.slice(at + 1).trim();
    if (name) sessions.set(name, parseInt(line.slice(0, at), 10) || 0);
  }
  return sessions;
}

export type SessionStatus = "running" | "waiting" | "idle" | "dead";

/** A poll's read: the status, and the key of the permission prompt up */
export interface StatusRead {
  status: SessionStatus;
  /** promptKey of the prompt on screen; null unless the status is waiting */
  prompt: string | null;
}

/**
 * The status and prompt of one captured pane, past the busy check: the
 * prompt is parsed once and reused for the waiting check
 */
export function readPane(content: string): {
  waiting: boolean;
  prompt: PermissionPrompt | null;
} {
  const prompt = parsePermissionPrompt(content.split("\n"), 1000);
  return { waiting: checkWaitingPatterns(content, prompt), prompt };
}

/** The prompt read last on a pane: its key, and the fullest text seen of it */
export interface PromptSeen {
  key: string;
  text: string;
}

/**
 * The permission prompt on a waiting pane, given whether the parser read a
 * prompt on it and the one read last. Its key is promptKey of the block
 * when it was first read.
 *
 * A prompt the parser can't read at this width (a pane squeezed by a phone)
 * whose block is still drawn letter for letter as the one read last keeps
 * its key: it is the same prompt, still up, not answered.
 *
 * So does a prompt taller than its pane. It is drawn with its top cut off,
 * by a different amount at every pane size, so its block changes each time
 * the owner opens it on another screen. A block that is the end of the one
 * read last (or the other way round, when the pane grew) is the same
 * prompt; the fullest text is kept, so every later cut still matches it
 */
export function paneSeen(
  content: string,
  parsed: boolean,
  last: PromptSeen | null
): PromptSeen | null {
  if (!parsed && !last) return null;
  const text = promptText(content.split("\n"));
  if (text === null) return null;
  if (last && samePromptText(text, last.text))
    return {
      key: last.key,
      text: text.length > last.text.length ? text : last.text,
    };
  return parsed ? { key: keyOfText(text), text } : null;
}

interface StateTracker {
  lastChangeTime: number;
  acknowledged: boolean;
  lastActivityTimestamp: number;
  spikeWindowStart: number | null;
  spikeChangeCount: number;
}

interface SessionCache {
  data: Map<string, number>;
  updatedAt: number;
}

// Content analysis helpers (also lib/session-ready.ts)
export function checkBusyIndicators(content: string): boolean {
  const lines = content.split("\n");
  // Focus on last 10 lines to avoid old scrollback false positives
  const recentContent = lines.slice(-10).join("\n").toLowerCase();

  // Check text indicators in recent lines
  if (BUSY_INDICATORS.some((ind) => recentContent.includes(ind))) return true;

  // Its turn ended but it waits on its own background work (a workflow,
  // agents, a shell) and carries on when that finishes
  if (BACKGROUND_WAIT.test(lines.slice(-16).join("\n"))) return true;

  // Check whimsical words + "tokens" pattern in recent lines
  if (
    recentContent.includes("tokens") &&
    WHIMSICAL_WORDS.some((w) => recentContent.includes(w))
  )
    return true;

  // Check spinners in last 5 lines
  const last5 = lines.slice(-5).join("");
  if (SPINNER_CHARS.some((s) => last5.includes(s))) return true;

  return false;
}

export function checkWaitingPatterns(
  content: string,
  prompt?: PermissionPrompt | null
): boolean {
  const lines = content.split("\n");
  const recentLines = lines.slice(-5).join("\n");
  if (WAITING_PATTERNS.some((p) => p.test(recentLines))) return true;
  // Claude Code's selection prompts put the question well above the last
  // five lines; the parser finds the whole block (width only affects wrapping)
  const parsed =
    prompt === undefined ? parsePermissionPrompt(lines, 1000) : prompt;
  if (parsed !== null) return true;
  // AskUserQuestion's screen: its footer can sit above blank rows and the
  // session label, past what the prompt parser reads
  return parseAskScreen(lines) !== null;
}

class SessionStatusDetector {
  private trackers = new Map<string, StateTracker>();
  /** The key of the prompt last read up, per session */
  private keys = new Map<string, PromptSeen>();
  private cache: SessionCache = { data: new Map(), updatedAt: 0 };

  // Cache management
  async refreshCache(): Promise<void> {
    if (Date.now() - this.cache.updatedAt < CONFIG.CACHE_VALIDITY_MS) return;

    try {
      const { stdout } = await execAsync(
        `tmux list-sessions -F '${SESSION_LIST_FORMAT}' 2>/dev/null || echo ""`
      );

      this.cache = { data: parseSessionList(stdout), updatedAt: Date.now() };
    } catch {
      // Keep existing cache on error
    }
  }

  sessionExists(name: string): boolean {
    return this.cache.data.has(name);
  }

  getTimestamp(name: string): number {
    return this.cache.data.get(name) || 0;
  }

  async capturePane(name: string): Promise<string> {
    try {
      const { stdout } = await execAsync(
        `tmux capture-pane -t "${name}" -p 2>/dev/null || echo ""`
      );
      return stdout.trim();
    } catch {
      return "";
    }
  }

  private getTracker(name: string, timestamp: number): StateTracker {
    let tracker = this.trackers.get(name);
    if (!tracker) {
      tracker = {
        lastChangeTime: Date.now() - CONFIG.ACTIVITY_COOLDOWN_MS,
        acknowledged: true,
        lastActivityTimestamp: timestamp,
        spikeWindowStart: null,
        spikeChangeCount: 0,
      };
      this.trackers.set(name, tracker);
    }
    return tracker;
  }

  // Spike detection: filters single activity spikes from sustained activity
  private processSpikeDetection(
    tracker: StateTracker,
    currentTimestamp: number
  ): "running" | null {
    const now = Date.now();
    const timestampChanged = tracker.lastActivityTimestamp !== currentTimestamp;

    if (timestampChanged) {
      tracker.lastActivityTimestamp = currentTimestamp;

      const windowExpired =
        tracker.spikeWindowStart === null ||
        now - tracker.spikeWindowStart > CONFIG.SPIKE_WINDOW_MS;

      if (windowExpired) {
        // Start new detection window
        tracker.spikeWindowStart = now;
        tracker.spikeChangeCount = 1;
      } else {
        // Within window - count change
        tracker.spikeChangeCount++;
        if (tracker.spikeChangeCount >= CONFIG.SUSTAINED_THRESHOLD) {
          // Sustained activity confirmed
          tracker.lastChangeTime = now;
          tracker.acknowledged = false;
          tracker.spikeWindowStart = null;
          tracker.spikeChangeCount = 0;
          return "running";
        }
      }
    } else if (
      tracker.spikeChangeCount === 1 &&
      tracker.spikeWindowStart !== null
    ) {
      // Check if single spike should be filtered
      if (now - tracker.spikeWindowStart > CONFIG.SPIKE_WINDOW_MS) {
        tracker.spikeWindowStart = null;
        tracker.spikeChangeCount = 0;
      }
    }

    return null;
  }

  private isInSpikeWindow(tracker: StateTracker): boolean {
    return (
      tracker.spikeWindowStart !== null &&
      Date.now() - tracker.spikeWindowStart < CONFIG.SPIKE_WINDOW_MS
    );
  }

  private isInCooldown(tracker: StateTracker): boolean {
    return Date.now() - tracker.lastChangeTime < CONFIG.ACTIVITY_COOLDOWN_MS;
  }

  private getIdleOrWaiting(tracker: StateTracker): SessionStatus {
    return tracker.acknowledged ? "idle" : "waiting";
  }

  async getStatus(sessionName: string): Promise<SessionStatus> {
    return (await this.read(sessionName)).status;
  }

  private keyOf(
    sessionName: string,
    content: string,
    parsed: boolean
  ): string | null {
    const seen = paneSeen(content, parsed, this.keys.get(sessionName) ?? null);
    if (seen) this.keys.set(sessionName, seen);
    else this.keys.delete(sessionName);
    return seen?.key ?? null;
  }

  /** The status, plus the key of the permission prompt when one is up */
  async read(sessionName: string): Promise<StatusRead> {
    const status = await this.readStatus(sessionName);
    if (status.status !== "waiting" || status.content === undefined) {
      this.keys.delete(sessionName);
      return { status: status.status, prompt: null };
    }
    return {
      status: "waiting",
      prompt: this.keyOf(sessionName, status.content, !!status.prompt),
    };
  }

  private async readStatus(sessionName: string): Promise<{
    status: SessionStatus;
    prompt?: PermissionPrompt | null;
    /** The pane, when it was read past the busy check */
    content?: string;
  }> {
    await this.refreshCache();

    // Dead check
    if (!this.sessionExists(sessionName)) {
      this.trackers.delete(sessionName);
      this.keys.delete(sessionName);
      return { status: "dead" };
    }

    const timestamp = this.getTimestamp(sessionName);
    const tracker = this.getTracker(sessionName, timestamp);
    const content = await this.capturePane(sessionName);

    // Ctrl+Z left the agent paused with no shell to `fg` it: bring it back
    void resumeIfSuspended(sessionName, content);

    // 1. Busy indicators in last 10 lines (highest priority - Claude is actively working)
    // No activity timestamp check needed since we only look at recent terminal lines
    if (checkBusyIndicators(content)) {
      tracker.lastChangeTime = Date.now();
      tracker.acknowledged = false;
      return { status: "running" };
    }

    // 2. Waiting patterns (only if not actively running)
    const pane = readPane(content);
    if (pane.waiting)
      return { status: "waiting", prompt: pane.prompt, content };

    // 3. Spike detection
    const spikeResult = this.processSpikeDetection(tracker, timestamp);
    if (spikeResult) return { status: spikeResult, content };

    // 4. During spike window, maintain stable status
    if (this.isInSpikeWindow(tracker)) {
      return {
        status: this.isInCooldown(tracker)
          ? "running"
          : this.getIdleOrWaiting(tracker),
        content,
      };
    }

    // 5. Cooldown check
    if (this.isInCooldown(tracker)) return { status: "running" };

    // 6. Cooldown expired
    return { status: this.getIdleOrWaiting(tracker), content };
  }

  acknowledge(sessionName: string): void {
    const tracker = this.trackers.get(sessionName);
    if (tracker) tracker.acknowledged = true;
  }

  async getAllStatuses(names: string[]): Promise<Map<string, SessionStatus>> {
    await this.refreshCache();
    const results = await Promise.all(
      names.map(async (name) => ({ name, status: await this.getStatus(name) }))
    );
    return new Map(results.map((r) => [r.name, r.status]));
  }

  cleanup(): void {
    for (const [name] of this.trackers) {
      if (!this.sessionExists(name)) this.trackers.delete(name);
    }
    for (const name of this.keys.keys()) {
      if (!this.sessionExists(name)) this.keys.delete(name);
    }
  }
}

export const statusDetector = new SessionStatusDetector();
