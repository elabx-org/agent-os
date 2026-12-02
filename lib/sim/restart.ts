/**
 * What a simulator helper's exit means, and whether (and when) the machine
 * service starts it again. Pure, so the policy is one table with one test.
 */
import type { Ended, ExitKind } from "./types";

/** Exit codes from scripts/sim-helper/wire.h */
const EXIT_OK = 0;
const EXIT_PROTOCOL = 2;
const EXIT_UNSUPPORTED = 3;
const EXIT_DEVICE = 4;
const EXIT_BUSY = 5;
const EXIT_INTERNAL = 6;
const EXIT_BAD_ARGS = 64;

export function classifyExit(
  code: number | null,
  signal: string | null,
  ended?: Ended | null
): ExitKind {
  if (signal) return "crash";
  switch (code) {
    case EXIT_OK:
      return "normal";
    case EXIT_UNSUPPORTED:
      return "unsupported";
    case EXIT_DEVICE:
      return "device_gone";
    case EXIT_BUSY:
      return "busy";
    case EXIT_PROTOCOL:
    case EXIT_BAD_ARGS:
      // Our own bug: the service sent something the helper can't read.
      return "protocol";
    case EXIT_INTERNAL:
      return ended?.reason === "internal" ? "crash" : "parent_stalled";
    default:
      return "crash";
  }
}

const CRASH_DELAYS = [1000, 2000, 4000, 8000, 16000];

/**
 * How long to wait before starting the helper again, or null for "don't".
 * recentRestarts: when earlier restarts after an exit of this same kind
 * happened (ms timestamps).
 */
export function restartDelay(
  kind: ExitKind,
  recentRestarts: readonly number[],
  now: number
): number | null {
  const within = (ms: number) =>
    recentRestarts.filter((t) => t <= now && now - t < ms).length;
  switch (kind) {
    case "normal":
    case "unsupported":
    case "device_gone":
      return null;
    case "busy":
      return within(10_000) > 0 ? null : 2000;
    case "protocol":
      return within(10 * 60_000) > 0 ? null : 1000;
    case "crash":
    case "parent_stalled": {
      const n = within(120_000);
      return n < CRASH_DELAYS.length ? CRASH_DELAYS[n] : null;
    }
  }
}

/** Plain words for the owner when the picture stops for good. */
export function exitText(kind: ExitKind): string {
  switch (kind) {
    case "normal":
      return "The simulator picture stopped.";
    case "unsupported":
      return "This Xcode doesn't support the live picture. AgentOS shows a still picture instead.";
    case "device_gone":
      return "The simulator was shut down.";
    case "busy":
      return "Another AgentOS on this Mac is already showing this simulator.";
    case "protocol":
    case "crash":
    case "parent_stalled":
      return "The simulator picture stopped.";
  }
}
