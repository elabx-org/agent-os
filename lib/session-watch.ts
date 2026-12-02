/**
 * The one poll of the managed tmux sessions (every 3s, a status counts once
 * it reads the same twice in a row). The push watcher, the queue dispatcher,
 * turn snapshots and later Limited and auto-resume subscribe to its edges
 * instead of polling tmux themselves. Started by lib/tickers.ts.
 */

import { exec } from "child_process";
import { promisify } from "util";
import {
  statusDetector,
  type SessionStatus,
  type StatusRead,
} from "./status-detector";
import {
  getManagedSessionPattern,
  getSessionIdFromName,
} from "./providers/registry";
import { tickersDisabled } from "./flags";

const execAsync = promisify(exec);

const POLL_MS = 3000;

export interface WatchEdge {
  tmuxName: string;
  /** The AgentOS session id (getSessionIdFromName) */
  sessionId: string;
  /** The stable status before; null on first sight (never an edge) */
  from: SessionStatus;
  /** "gone": the tmux session ended */
  to: SessionStatus | "gone";
  /** How long it ran before this edge, 0 when it wasn't running */
  workedMs: number;
  at: number;
  /** The read that made this edge had a permission prompt up */
  promptUp?: boolean;
}

/**
 * A permission prompt's own life, apart from the status: "up" when a prompt
 * read twice in a row was not announced yet (by an edge to waiting or an
 * earlier "up"), "gone" when an announced prompt read absent twice in a row
 */
export interface PromptEvent {
  tmuxName: string;
  sessionId: string;
  kind: "up" | "gone";
  key: string | null;
  at: number;
}

export interface WatchedStatus {
  status: SessionStatus;
  /** When it became stable in this status (ms) */
  since: number;
}

interface Track {
  sessionId: string;
  /** The status acted on, after it read the same twice in a row */
  stable: SessionStatus;
  candidate: SessionStatus;
  runningSince: number | null;
  since: number;
  /** The prompt key last read, and the one read twice in a row */
  pCand: string | null;
  pStable: string | null;
  /** The prompt key last announced; null once none was up twice */
  announced: string | null;
}

/**
 * The two-reads stability rule, without the reading: feed it each poll's
 * statuses and it returns the edges. First sight only learns.
 */
export class WatchTracker {
  private tracks = new Map<string, Track>();

  /**
   * One read of a session. Returns the status edge, if any; prompt events
   * go to `out`. A prompt is announced once per key: by the edge to waiting
   * that has it up, else by an "up" once it reads twice in a row, whatever
   * the status did before (a prompt can follow a stable waiting)
   */
  observe(
    tmuxName: string,
    status: SessionStatus,
    now: number,
    prompt: string | null = null,
    out?: PromptEvent[]
  ): WatchEdge | null {
    const track = this.tracks.get(tmuxName);
    if (!track) {
      // First sight (or a server restart): learn, don't announce
      this.tracks.set(tmuxName, {
        sessionId: getSessionIdFromName(tmuxName),
        stable: status,
        candidate: status,
        runningSince: status === "running" ? now : null,
        since: now,
        pCand: prompt,
        pStable: prompt,
        announced: prompt,
      });
      return null;
    }
    const edge = this.statusEdge(tmuxName, track, status, now, prompt);
    // The edge to waiting with a prompt up is the one announced as needsYou
    if (edge?.to === "waiting" && prompt !== null) track.announced = prompt;

    const twice = prompt === track.pCand;
    track.pCand = prompt;
    if (twice) track.pStable = prompt;
    if (twice && prompt !== null && prompt !== track.announced) {
      track.announced = prompt;
      out?.push({
        tmuxName,
        sessionId: track.sessionId,
        kind: "up",
        key: prompt,
        at: now,
      });
    } else if (twice && prompt === null && track.announced !== null) {
      track.announced = null;
      out?.push({
        tmuxName,
        sessionId: track.sessionId,
        kind: "gone",
        key: null,
        at: now,
      });
    }
    return edge;
  }

  private statusEdge(
    tmuxName: string,
    track: Track,
    status: SessionStatus,
    now: number,
    prompt: string | null
  ): WatchEdge | null {
    if (status !== track.candidate) {
      track.candidate = status;
      return null;
    }
    if (status === track.stable) return null;

    const from = track.stable;
    const workedMs = track.runningSince ? now - track.runningSince : 0;
    track.stable = status;
    track.runningSince = status === "running" ? now : null;
    track.since = now;
    return {
      tmuxName,
      sessionId: track.sessionId,
      from,
      to: status,
      workedMs,
      at: now,
      promptUp: prompt !== null,
    };
  }

  /** Forgets the sessions not seen in this poll: a "gone" edge each */
  sweep(seen: ReadonlySet<string>, now: number): WatchEdge[] {
    const edges: WatchEdge[] = [];
    for (const [tmuxName, track] of this.tracks) {
      if (seen.has(tmuxName)) continue;
      this.tracks.delete(tmuxName);
      edges.push({
        tmuxName,
        sessionId: track.sessionId,
        from: track.stable,
        to: "gone",
        workedMs: track.runningSince ? now - track.runningSince : 0,
        at: now,
        promptUp: false,
      });
    }
    return edges;
  }

  latest(sessionId: string): WatchedStatus | null {
    for (const track of this.tracks.values()) {
      if (track.sessionId === sessionId)
        return { status: track.stable, since: track.since };
    }
    return null;
  }

  clear(): void {
    this.tracks.clear();
  }
}

export interface WatchReader {
  /** The managed tmux session names */
  list(): Promise<string[]>;
  /** A bare status reads as no prompt up */
  status(tmuxName: string): Promise<SessionStatus | StatusRead>;
}

async function managedSessions(): Promise<string[]> {
  const pattern = getManagedSessionPattern();
  try {
    const { stdout } = await execAsync(
      "tmux list-sessions -F '#{session_name}' 2>/dev/null || true"
    );
    return stdout.split("\n").filter((name) => pattern.test(name));
  } catch {
    return [];
  }
}

const tmuxReader: WatchReader = {
  list: managedSessions,
  status: (tmuxName) => statusDetector.read(tmuxName),
};

/**
 * One poll: reads every session in turn and hands each edge to `emit`, then
 * that session's prompt events to `emitPrompt`
 */
export async function pollOnce(
  tracker: WatchTracker,
  reader: WatchReader,
  emit: (edge: WatchEdge) => void,
  now: () => number = Date.now,
  emitPrompt?: (event: PromptEvent) => void
): Promise<void> {
  const names = await reader.list();
  const seen = new Set<string>();
  for (const tmuxName of names) {
    seen.add(tmuxName);
    const read = await reader.status(tmuxName);
    const { status, prompt } =
      typeof read === "string" ? { status: read, prompt: null } : read;
    const events: PromptEvent[] = [];
    const edge = tracker.observe(tmuxName, status, now(), prompt, events);
    if (edge) emit(edge);
    if (emitPrompt) for (const event of events) emitPrompt(event);
  }
  for (const edge of tracker.sweep(seen, now())) emit(edge);
}

// On globalThis: server.ts (the poll) and the API routes (Next's bundle,
// which read latest()) load separate copies of this module
const shared = globalThis as unknown as {
  __agentosWatch?: {
    tracker: WatchTracker;
    subscribers: Set<(edge: WatchEdge) => void>;
    prompts?: Set<(event: PromptEvent) => void>;
    /** Who needs the poll; it skips (and forgets) while nobody does */
    wants: Set<() => boolean>;
    started: boolean;
  };
};

function state() {
  shared.__agentosWatch ??= {
    tracker: new WatchTracker(),
    subscribers: new Set(),
    prompts: new Set(),
    wants: new Set(),
    started: false,
  };
  return shared.__agentosWatch;
}

function emit(edge: WatchEdge): void {
  for (const cb of state().subscribers) {
    try {
      cb(edge);
    } catch (error) {
      console.error("[session-watch] subscriber:", error);
    }
  }
}

function emitPrompt(event: PromptEvent): void {
  for (const cb of prompts()) {
    try {
      cb(event);
    } catch (error) {
      console.error("[session-watch] prompt subscriber:", error);
    }
  }
}

/** Older copies of the shared state (a hot reload) had no prompt set */
function prompts(): Set<(event: PromptEvent) => void> {
  const watch = state();
  watch.prompts ??= new Set();
  return watch.prompts;
}

/** Called when a prompt comes up unannounced or goes; returns the unsubscribe */
export function onPrompt(cb: (event: PromptEvent) => void): () => void {
  const set = prompts();
  set.add(cb);
  return () => set.delete(cb);
}

/** Called on every stable status change; returns the unsubscribe */
export function onEdge(cb: (edge: WatchEdge) => void): () => void {
  const { subscribers } = state();
  subscribers.add(cb);
  return () => subscribers.delete(cb);
}

/**
 * Registers a need for the poll (the push watcher always, the dispatcher
 * while the queue or snapshots are on somewhere); returns the release
 */
export function wantWatch(needed: () => boolean): () => void {
  const { wants } = state();
  wants.add(needed);
  return () => wants.delete(needed);
}

/** The last stable status seen for a session, null when not watched yet */
export function latest(sessionId: string): WatchedStatus | null {
  return state().tracker.latest(sessionId);
}

function wanted(): boolean {
  for (const needed of state().wants) {
    try {
      if (needed()) return true;
    } catch {
      // A broken check doesn't keep the poll alive
    }
  }
  return false;
}

/** Starts the poll once; later calls do nothing */
export function startSessionWatch(): void {
  const watch = state();
  if (watch.started || tickersDisabled()) return;
  watch.started = true;
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    if (!wanted()) {
      // Relearn from scratch when needed again, so a pause isn't an edge
      watch.tracker.clear();
      return;
    }
    busy = true;
    try {
      await pollOnce(watch.tracker, tmuxReader, emit, Date.now, emitPrompt);
    } catch (error) {
      console.error("[session-watch] poll:", error);
    } finally {
      busy = false;
    }
  }, POLL_MS).unref();
}
