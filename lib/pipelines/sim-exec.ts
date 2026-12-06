/**
 * Where a pipeline's simulator step runs inside the command runner
 * (lib/commands/runner.ts): its run folder and state file, written the way
 * the wrapper (scripts/agentos-command.mjs) writes them, its output lines,
 * its time limit and its stop, while lib/pipelines/sim-run.ts does the
 * step. Also the run's end and the sweep for its temporary simulator
 * (lib/sim/run-sims.ts), with this Mac's real simctl, switches and limits.
 * Server only.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runPaths, runsRoot, type RunState } from "../commands/exec";
import type { EndReason } from "../commands/types";
import type { JobRow } from "../jobs/store";
import { spaceRecord } from "./space-store";
import { abortableSleep, runSimStep, type SimRunDeps } from "./sim-run";
import type { SimWire } from "./sim-steps";
import { SIM_WORDS } from "./sim-steps";
import { PL_ID } from "./types";
import { RECORD_FILE, type RunSimDeps } from "../sim/run-sims";

type StopWhy = "cancelled" | "switch_off" | "timeout";

interface Going {
  ctrl: AbortController;
  why: StopWhy | null;
}

const shared = globalThis as typeof globalThis & {
  __agentosSimSteps?: Map<string, Going>;
};
const going = () => (shared.__agentosSimSteps ??= new Map());

/** A simulator step of this process is going (the runner then never calls it lost) */
export const simStepGoing = (id: string) => going().has(id);

/** Stops a going simulator step: it ends at its next check, as stopped */
export function abortSimStep(id: string, why: StopWhy): boolean {
  const g = going().get(id);
  if (!g) return false;
  g.why ??= why;
  g.ctrl.abort();
  return true;
}

/** AgentOS's simulator folder, without making it (a server with no simulator never has one) */
const simDir = () =>
  path.join(
    process.env.AGENT_OS_HOME || path.join(os.homedir(), ".agent-os"),
    "sim"
  );

/** The run is over here: its one copy of the code is no longer being made or used */
export function runOverHere(run: string): boolean {
  if (!PL_ID.test(run)) return true;
  const r = spaceRecord(run);
  return !r || (r.state !== "making" && r.state !== "live");
}

/** This Mac's real things for a run's temporary simulator */
export async function realRunSimDeps(): Promise<RunSimDeps> {
  const [{ simctl, forgetDeviceList }, sessions, gate, usage] =
    await Promise.all([
      import("../sim/simctl"),
      import("../sim/sessions"),
      import("../sim/gate"),
      import("../sim/usage"),
    ]);
  const dir = simDir();
  return {
    dir,
    simctl: simctl(),
    now: () => Date.now(),
    runOver: runOverHere,
    liveCount: () => sessions.liveCount(),
    most: () => gate.simSettingsHere().most,
    macName: () => sessions.thisMacName(),
    forget: forgetDeviceList,
    onDeleted: (rec) =>
      usage.appendUsage(dir, {
        at: Date.now(),
        device: rec.udid ?? "",
        name: rec.name,
        who: "owner",
        client: null,
        via: "link",
        kind: "stop",
        n: 1,
        pipeline: rec.title || "A pipeline run",
      }),
  };
}

async function realDeps(): Promise<SimRunDeps> {
  const [sims, machine, gate, platform, chats, usage] = await Promise.all([
    realRunSimDeps(),
    import("../link/machine"),
    import("../sim/gate"),
    import("../sim/platform"),
    import("../sim/chat-switch"),
    import("../sim/usage"),
  ]);
  return {
    sims,
    commandsAllowed: () =>
      machine.hubCommands() && machine.hubAgents() === true,
    simOn: () => gate.hubSimWord()?.on === true,
    platform: () => platform.simPlatform(),
    chatsOn: () => chats.chatsOn(sims.dir),
    usage: (line) => usage.appendUsage(sims.dir, line),
    sleep: abortableSleep,
    orient: async (udid, how) => {
      const { setOrientation } = await import("../sim/displays");
      return setOrientation(
        udid,
        how === "portrait"
          ? "turn-portrait"
          : how === "landscape-left"
            ? "turn-left"
            : "turn-right"
      );
    },
  };
}

const anyRecord = () => fs.existsSync(path.join(simDir(), RECORD_FILE));

/** The hub said the run ended: its temporary simulator goes */
export async function endPipelineSims(run: string): Promise<void> {
  if (!anyRecord()) return;
  const { endRunSims } = await import("../sim/run-sims");
  await endRunSims(run, await realRunSimDeps());
}

/** With the copies' sweep: every temporary simulator whose run is over here goes */
export async function sweepPipelineSims(): Promise<void> {
  if (!anyRecord()) return;
  const { sweepRunSims } = await import("../sim/run-sims");
  await sweepRunSims(await realRunSimDeps());
}

function writeState(file: string, st: RunState): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(st), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Starts a simulator step of a command run here, in its run's copy of the
 * code: its folder and state file now, the step itself in the background.
 * `deps`: the tests' own
 */
export async function startSimStep(
  row: Pick<JobRow, "id" | "limit_ms">,
  wire: SimWire,
  cwd: string,
  logPath?: string,
  deps?: SimRunDeps
): Promise<void> {
  const paths = runPaths(row.id);
  await fsp.mkdir(runsRoot(), { recursive: true, mode: 0o700 });
  await fsp.mkdir(paths.dir, { mode: 0o700 });
  // What kept files read: where its copy is
  await fsp.writeFile(
    paths.spec,
    JSON.stringify({ v: 1, id: row.id, sim: wire.kind, cwd }),
    { mode: 0o600, flag: "wx" }
  );
  const log = logPath ?? paths.log;
  const startedAt = Date.now();
  let bytes = 0;
  const base: RunState = {
    wrapperPid: null,
    pid: null,
    pgid: null,
    pidStart: null,
    startedAt,
    final: false,
    endedAt: null,
    exitCode: null,
    signal: null,
    reason: null,
    error: null,
    bytes: 0,
    dropped: 0,
    cutAt: null,
  };
  fs.writeFileSync(log, "", { flag: "a", mode: 0o600 });
  writeState(paths.state, base);
  const g: Going = { ctrl: new AbortController(), why: null };
  going().set(row.id, g);
  const say = (line: string) => {
    const text = `${line.replace(/[\r\n]+/g, " ").slice(0, 500)}\n`;
    try {
      fs.appendFileSync(log, text);
      bytes += Buffer.byteLength(text);
    } catch {
      // its output is best effort; its end is what counts
    }
  };
  const limit = setTimeout(
    () => abortSimStep(row.id, "timeout"),
    row.limit_ms ?? 15 * 60_000
  );
  limit.unref?.();
  void (async () => {
    let result: { ok: true } | { ok: false; error: string };
    try {
      result = await runSimStep(
        { cmd: row.id, wire, cwd, say, signal: g.ctrl.signal },
        deps ?? (await realDeps())
      );
    } catch (error) {
      console.error("[pipelines] simulator step", row.id, error);
      result = { ok: false, error: SIM_WORDS.failed };
    }
    clearTimeout(limit);
    if (!result.ok && !g.why) say(result.error);
    const reason: EndReason = g.why ?? (result.ok ? "exit" : "error");
    try {
      writeState(paths.state, {
        ...base,
        final: true,
        endedAt: Date.now(),
        exitCode: result.ok ? 0 : g.why ? null : 1,
        reason,
        error: !result.ok && !g.why ? result.error : null,
        bytes,
      });
    } catch (error) {
      console.error("[pipelines] simulator step state", row.id, error);
    }
    going().delete(row.id);
    // Stopped because its run ended: the run's simulator may be left now
    if (runOverHere(wire.run))
      void endPipelineSims(wire.run).catch((error) =>
        console.error("[pipelines] temporary simulator", error)
      );
  })();
}
