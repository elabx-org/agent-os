/**
 * The words the command run screens say: where a command can go, whose
 * code it got, and whether the Run a command form can start. Client-safe
 * and pure.
 */

import type { JobCode, JobState } from "../jobs/types";
import { SLOTS, cleanCommandText, limitWords, type CodeFrom } from "./types";

/** Where a command can go (GET /api/commands/targets) */
export interface TargetFacts {
  id: string;
  name: string;
  on: boolean;
  online: boolean;
  ready: boolean | null;
  running: number;
  queued: number;
}

export type TargetStatus = "ready" | "busy" | "offline" | "update" | "off";

export function targetStatus(t: TargetFacts): TargetStatus {
  if (!t.on) return "off";
  if (!t.online) return "offline";
  if (t.ready === false) return "update";
  return t.running > 0 || t.queued > 0 ? "busy" : "ready";
}

/** It can take a command now (one that is busy queues it) */
export const canPick = (t: TargetFacts) => {
  const s = targetStatus(t);
  return s === "ready" || s === "busy";
};

/** The line under a place in the picker */
export function targetLine(t: TargetFacts): string {
  switch (targetStatus(t)) {
    case "off":
      return `Commands are off for ${t.name}. Turn them on in Settings, Machines.`;
    case "offline":
      return "Offline";
    case "update":
      return "Needs an update";
    case "busy": {
      const line = [
        t.running > 0 ? `Running ${t.running}` : null,
        t.queued > 0 ? `${t.queued} waiting` : null,
      ]
        .filter(Boolean)
        .join(", ");
      // Every place there is taken: a new one queues
      return t.running >= SLOTS || t.queued > 0
        ? `${line}. A new one waits its turn.`
        : line;
    }
    case "ready":
      return "Ready";
  }
}

/** The first place a command can go, else null */
export const firstReady = (targets: readonly TargetFacts[]) =>
  targets.find((t) => targetStatus(t) === "ready") ??
  targets.find(canPick) ??
  null;

/** "The chat's code at a1b2c3d, with 3 unsaved files" */
export function codeLine(
  from: (Pick<CodeFrom, "kind"> & Partial<Pick<CodeFrom, "commit">>) | null,
  code: JobCode | null,
  state: JobState
): string {
  const whose =
    from?.kind === "project"
      ? from.commit && !code
        ? `The project's code at ${from.commit.slice(0, 7)}`
        : "The project's code"
      : "The chat's code";
  if (!code) {
    if (state === "queued" || state === "sending")
      return `${whose}, copied when it starts`;
    return state === "failed" || state === "stopped"
      ? "No code was copied"
      : "No code: that folder isn't a git repository";
  }
  const at = code.head ? ` at ${code.head.slice(0, 7)}` : "";
  const unsaved =
    code.unsaved > 0
      ? `, with ${code.unsaved} unsaved ${code.unsaved === 1 ? "file" : "files"}`
      : "";
  return `${whose}${at}${unsaved}`;
}

/** "1m 3s", "48s", "1h 3m" */
function took(ms: number): string {
  if (ms < 1000) return "less than a second";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/**
 * A command run's state in one plain sentence: the server's words
 * (commandResultText), with the time a running one has run kept current
 */
export function commandSentence(
  machineName: string,
  facts: {
    state: string;
    offline: boolean;
    startedAt: number | null;
    result: string;
  },
  now: number
): string {
  if (facts.state === "running" && !facts.offline && facts.startedAt)
    return `Running on ${machineName} for ${took(now - facts.startedAt)}`;
  return facts.result;
}

/** "2 large files were left out"; null when none were */
export function skippedLine(code: JobCode | null): string | null {
  if (!code || code.skipped <= 0) return null;
  return code.skipped === 1
    ? "1 large file was left out"
    : `${code.skipped} large files were left out`;
}

/** The time limits the form offers, in minutes */
export const LIMIT_CHOICES = [10, 30, 60, 180] as const;
export const limitChoiceText = (minutes: number) =>
  limitWords(minutes * 60_000);

export interface CommandForm {
  target: TargetFacts | null;
  code: string;
  command: string;
}

/** Why the form can't start yet; null when it can */
export function formProblem(form: CommandForm): string | null {
  if (!form.target) return "Pick where it runs.";
  if (!canPick(form.target)) return "That place can't run commands right now.";
  if (!form.code) return "Pick whose code it runs on.";
  if (!form.command.trim()) return "Type a command.";
  const check = cleanCommandText(form.command);
  return check.ok ? null : check.error;
}

/** A code choice's value in the form: "session:<id>" or "project:<id>" */
export function codeChoice(
  value: string
): { session: string } | { project: string } | null {
  const m = /^(session|project):(.+)$/.exec(value);
  if (!m) return null;
  return m[1] === "session" ? { session: m[2] } : { project: m[2] };
}
