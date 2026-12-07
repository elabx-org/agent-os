/**
 * "Watch the simulator" on a pipeline run's page: a step that uses the
 * run's temporary simulator (install-in-simulator, screenshots, the fold
 * poses step) offers it while it runs, and it opens the live simulator on
 * the run's machine with that run's simulator chosen. Pure and client-safe.
 */
import { HERE } from "../commands/types";
import { PL_ID } from "./types";

/** The start of a run's temporary simulator's name ("AgentOS run 1a2b3c ") */
export function runSimPrefix(run: string): string {
  return `AgentOS run ${run.slice(3, 9)} `;
}

export const WATCH_SIM_WORDS = {
  button: "Watch the simulator",
  aria: (machine: string) => `Watch the simulator on ${machine}`,
};

export interface SimWatch {
  /** The simulator panel's target: "here" for this server, else the machine's id */
  target: string;
  /** The run's own simulator is the one whose name starts so */
  namePrefix: string;
}

/**
 * Where "Watch the simulator" opens, or null when it isn't offered: Labs'
 * iOS Simulator off, a step that doesn't use the simulator, or one that
 * isn't running now
 */
export function simWatchOf(i: {
  simOn: boolean;
  usesSimulator: boolean;
  state: string;
  run: string;
  machineId: string;
}): SimWatch | null {
  if (!i.simOn || !i.usesSimulator || i.state !== "going") return null;
  if (!PL_ID.test(i.run) || !i.machineId) return null;
  return {
    target: i.machineId === HERE ? "here" : i.machineId,
    namePrefix: runSimPrefix(i.run),
  };
}

/** The run's simulator in a Mac's list: the newest booted one of that name */
export function pickRunSim<
  T extends { udid: string; name: string; state: string },
>(devices: readonly T[], namePrefix: string): T | null {
  const mine = devices.filter((d) => d.name.startsWith(namePrefix));
  return mine.find((d) => d.state === "booted") ?? mine[0] ?? null;
}
