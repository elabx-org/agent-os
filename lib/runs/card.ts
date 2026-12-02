/**
 * The run card a chat draws where it called run_command: which tool call
 * is one, the run id its answer names, and, before it has answered, which
 * of the chat's command runs each call started (in order, by time and
 * machine). Pure and client-safe.
 */

import { HERE } from "../commands/types";

/** The AgentOS tool that starts a command run */
export const isRunCommandTool = (name: string | null | undefined): boolean =>
  !!name && /^mcp__agent-?os__run_command$/.test(name);

const RUN_IN_PREVIEW = /"run"\s*:\s*"(cmd_[0-9a-f]{12})"/;

/** The run id the tool's answer names; null until it has answered */
export function runIdFromPreview(
  preview: string | null | undefined
): string | null {
  if (!preview) return null;
  return RUN_IN_PREVIEW.exec(preview)?.[1] ?? null;
}

export interface CardCall {
  toolId: string;
  /** When the call was made, epoch ms */
  ts: number;
  /** The machine it asked for, as the tool's summary says it */
  machine: string;
  /** The id its answer named, when it has */
  runId?: string | null;
}

export interface CardRun {
  /** The command run's own id (cmd_…) */
  id: string;
  /** When it was asked for */
  queuedAt: number;
  machineId: string;
  machineName: string;
}

/** A run asked for this long before or after its call still pairs */
export const PAIR_BEFORE_MS = 5_000;
export const PAIR_AFTER_MS = 120_000;

/** Letters and digits only, lower case: "Mac Studio" is "macstudio" */
export const squash = (text: string) =>
  text.toLowerCase().replace(/[^a-z0-9]/g, "");

const HERE_NAMES = new Set(["thisserver", "hub", "here", squash(HERE)]);

function sameMachine(asked: string, run: CardRun): boolean {
  const a = squash(asked);
  if (!a) return true;
  if (run.machineId === HERE && HERE_NAMES.has(a)) return true;
  return a === squash(run.machineName) || a === squash(run.machineId);
}

/**
 * Each call's run: a call whose answer named its run takes that one; the
 * rest, in the order they were made, each take the earliest run not yet
 * taken that was asked for around then on the machine it named
 */
export function pairCalls(
  calls: readonly CardCall[],
  runs: readonly CardRun[]
): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  const known = new Set(runs.map((r) => r.id));
  for (const c of calls) {
    if (c.runId && known.has(c.runId) && !taken.has(c.runId)) {
      out.set(c.toolId, c.runId);
      taken.add(c.runId);
    }
  }
  const pool = [...runs].sort(
    (a, b) => a.queuedAt - b.queuedAt || a.id.localeCompare(b.id)
  );
  const open = calls
    .filter((c) => !out.has(c.toolId) && !c.runId)
    .sort((a, b) => a.ts - b.ts || a.toolId.localeCompare(b.toolId));
  for (const c of open) {
    const run = pool.find(
      (r) =>
        !taken.has(r.id) &&
        r.queuedAt >= c.ts - PAIR_BEFORE_MS &&
        r.queuedAt <= c.ts + PAIR_AFTER_MS &&
        sameMachine(c.machine, r)
    );
    if (run) {
      out.set(c.toolId, run.id);
      taken.add(run.id);
    }
  }
  return out;
}
