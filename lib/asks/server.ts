/**
 * Labs' Research and Compare models on this server: the engine's real deps
 * (lib/asks/engine.ts) and the loop that runs its passes. Each run gets an
 * empty folder of its own, <AgentOS data>/research/<id>/. Research's has
 * only the chat's scoped permissions in it (.claude/settings.json,
 * lib/asks/prompt.ts RESEARCH_SETTINGS); a comparison's leg-<n> folders
 * have nothing at all, so each of its chats asks first for anything. Every
 * chat starts in Ask first, marked as a job's. The loop runs on the hub
 * only, and only with one of the two flags on; a run whose flag is off is
 * stopped. Server only.
 */

import { randomInt } from "crypto";
import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { agentosHome } from "../commands/exec";
import { getFlag, onFlagsSaved, tickersDisabled } from "../flags";
import { isMachineMode } from "../link/machine";
import {
  endSession,
  lookAtSession,
  startMarkedClaude,
} from "../pipelines/agent-session";
import { noticeAskEnds } from "../runs/notify";
import {
  LOOK_MS,
  askPass,
  recoverAsks,
  stopAllAsks,
  type AskDeps,
} from "./engine";
import { RESEARCH_SETTINGS } from "./prompt";
import { askStore } from "./store";
import {
  ASK_ID,
  ASK_KINDS,
  REPORT_FILE,
  REPORT_MAX,
  type AskKind,
} from "./types";

export const researchRoot = () => path.join(agentosHome(), "research");

/** Only a run's own folder, right under the research folder, is ever removed */
export function isRunFolder(folder: string, root = researchRoot()): boolean {
  const resolved = path.resolve(folder);
  return (
    path.dirname(resolved) === path.resolve(root) &&
    ASK_ID.test(path.basename(resolved))
  );
}

/** The report, at most REPORT_MAX bytes; a link or anything but a file is none */
export async function readReportFile(cwd: string): Promise<string | null> {
  const file = path.join(cwd, REPORT_FILE);
  const stat = await fsp.lstat(file).catch(() => null);
  if (!stat || !stat.isFile()) return null;
  const handle = await fsp.open(file, fs.constants.O_RDONLY);
  try {
    const buf = Buffer.alloc(Math.min(stat.size, REPORT_MAX));
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    // A cut in the middle of a character drops it
    return buf.subarray(0, bytesRead).toString("utf8").replace(/�$/, "");
  } finally {
    await handle.close();
  }
}

/**
 * An empty folder for the chat: research's with its scoped permissions, a
 * comparison's with nothing, so nothing is allowed without asking
 */
export async function prepareFolder(
  cwd: string,
  kind: AskKind = "research"
): Promise<void> {
  if (kind === "compare") {
    await fsp.mkdir(cwd, { recursive: true, mode: 0o700 });
    return;
  }
  await fsp.mkdir(path.join(cwd, ".claude"), { recursive: true, mode: 0o700 });
  await fsp.writeFile(
    path.join(cwd, ".claude", "settings.json"),
    `${JSON.stringify(RESEARCH_SETTINGS, null, 2)}\n`,
    { mode: 0o600 }
  );
}

// On globalThis, as the other loops: one per process
const shared = globalThis as unknown as {
  __agentosAsks?: {
    timer: ReturnType<typeof setInterval> | null;
    busy: boolean;
    hooked: boolean;
    recovered: boolean;
    seen: Map<string, number>;
  };
};
const state = () =>
  (shared.__agentosAsks ??= {
    timer: null,
    busy: false,
    hooked: false,
    recovered: false,
    seen: new Map(),
  });

export function realAskDeps(): AskDeps {
  return {
    store: askStore(),
    now: () => Date.now(),
    folderFor: (id) => path.join(researchRoot(), id),
    prepare: prepareFolder,
    random: (k) => randomInt(k),
    start: ({ run, leg, cwd, prompt, title }) =>
      startMarkedClaude({
        name: title,
        cwd,
        prompt,
        // Ask first, never more: research's folder settings allow the rest
        permissionMode: "manual",
        job: { id: run.id, title },
        // A comparison's leg: its own agent and model
        ...(run.kind === "compare"
          ? { agentType: leg.agent, model: leg.model }
          : {}),
      }),
    look: lookAtSession,
    readReport: readReportFile,
    end: endSession,
    removeFolder: async (folder) => {
      if (!isRunFolder(folder)) return;
      await fsp.rm(folder, { recursive: true, force: true });
    },
    seen: state().seen,
  };
}

/** Each kind runs under the Labs flag of its own name */
export const kindOn = (kind: AskKind) => getFlag(kind);

/** Labs' Research or Compare models is on, here on the hub */
export const asksOn = () =>
  !isMachineMode() && ASK_KINDS.some((kind) => kindOn(kind));

const wanted = () => !tickersDisabled() && asksOn();

function stop(): void {
  const s = state();
  if (s.timer) clearInterval(s.timer);
  s.timer = null;
}

export async function askTick(): Promise<void> {
  const s = state();
  if (s.busy) return;
  if (!wanted()) return stop();
  s.busy = true;
  try {
    const deps = realAskDeps();
    if (!s.recovered) {
      s.recovered = true;
      const failed = await recoverAsks(deps);
      if (failed) console.log(`[asks] ${failed} cut off by the restart`);
    }
    // Nothing to follow most of the time: one cheap query
    if (deps.store.count(["queued", "running", "waiting"]) > 0) {
      // A run whose flag is off (turned off while AgentOS was down) stops
      for (const kind of ASK_KINDS)
        if (!kindOn(kind)) await stopAllAsks(deps, kind);
      await askPass(deps);
    }
    noticeAskEnds();
  } catch (error) {
    console.error("[asks] tick:", error);
  } finally {
    s.busy = false;
  }
}

/** Right after the owner started or stopped one: a pass now */
export function kickAsks(): void {
  if (wanted()) void askTick();
}

function sync(): void {
  const s = state();
  if (wanted()) {
    if (s.timer) return;
    s.timer = setInterval(() => void askTick(), LOOK_MS);
    s.timer.unref?.();
    void askTick();
  } else stop();
}

/** From lib/tickers.ts on the hub: nothing runs while the flag is off */
export function startAsksLoop(): void {
  if (tickersDisabled() || isMachineMode()) return;
  const s = state();
  if (!s.hooked) {
    s.hooked = true;
    onFlagsSaved((patch) => {
      if (!("research" in patch) && !("compare" in patch)) return;
      for (const kind of ASK_KINDS) {
        if (patch[kind] === false && !isMachineMode())
          void stopAllAsks(realAskDeps(), kind).catch((error) =>
            console.error("[asks] stopping:", error)
          );
      }
      sync();
    });
  }
  sync();
}
