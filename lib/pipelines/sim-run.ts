/**
 * A pipeline's simulator step on the Mac that holds the run's one copy of
 * the code. It is an ordinary command run in every way the hub sees (its
 * row, its output, its end, its kept files), but no shell runs: AgentOS
 * itself does the step here, in this process, through simctl (never a
 * shell, every argument checked). Its output is AgentOS's own progress
 * lines; its state file is written the way the wrapper writes one, so the
 * runner follows it to its end; a restart of this process ends it as lost.
 *
 * install-in-simulator: the .app at the step's path inside this run's copy
 * (every part a real folder inside the copy), its Info.plist read, the
 * run's own temporary simulator made and booted (lib/sim/run-sims.ts),
 * installed, opened. screenshots: that same simulator, a PNG per shot
 * written inside the copy where the step's keep list names it, so the
 * command run keeps them like any other kept files. Server only; every
 * outside thing comes in through SimRunDeps so the tests drive it.
 */
import fsp from "node:fs/promises";
import path from "node:path";
import {
  SIM_LINE,
  SIM_PROGRESS,
  SIM_WORDS,
  macSimWhyNot,
  shotFileName,
  shotKeepPaths,
  urlScheme,
  type SimWire,
} from "./sim-steps";
import { SHOT_WAIT_DEFAULT, type ShotOrientation } from "./types";
import { isBundleId } from "../sim/chat-types";
import {
  appSchemes,
  makeRunSim,
  noteApp,
  runSimOf,
  type RunSimDeps,
} from "../sim/run-sims";
import type { Simctl } from "../sim/simctl";
import type { ChatPose } from "../sim/chat-types";
import {
  POSE_PROGRESS,
  POSE_WORDS,
  poseFileName,
  poseKeep,
  type PoseWire,
} from "./extra-steps";
import type { UsageLine } from "../sim/usage";

export interface SimRunDeps {
  sims: RunSimDeps;
  commandsAllowed(): boolean;
  /** The hub said the simulator is on (a sealed, proven link) */
  simOn(): boolean;
  /** This server can run a simulator */
  platform(): boolean;
  /** This Mac's own half of "Let chats use the simulator" */
  chatsOn(): boolean;
  usage(line: UsageLine): void;
  /** Waits, or ends early when stopped */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /**
   * Holds a simulator this way through Xcode's devicectl
   * (lib/sim/displays.ts setOrientation); true when it did
   */
  orient(udid: string, how: ShotOrientation): Promise<boolean>;
}

export type SimStepResult = { ok: true } | { ok: false; error: string };

class Stopped extends Error {}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function inside(parent: string, child: string): boolean {
  const p = parent.endsWith(path.sep) ? parent : parent + path.sep;
  return child.startsWith(p);
}

/** The app folder inside the copy: every part a real folder, no link anywhere; null when not */
export async function appInCopy(
  cwd: string,
  rel: string
): Promise<string | null> {
  let cur = cwd;
  for (const part of rel.split("/")) {
    if (!part || part === "." || part === "..") return null;
    cur = path.join(cur, part);
    try {
      const st = await fsp.lstat(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) return null;
    } catch {
      return null;
    }
  }
  try {
    const realCwd = await fsp.realpath(cwd);
    const real = await fsp.realpath(cur);
    return inside(realCwd, real) ? real : null;
  } catch {
    return null;
  }
}

/** The folder the shots go in, made inside the copy, no link on the way */
async function shotsFolder(cwd: string, rel: string): Promise<string | null> {
  let cur = cwd;
  for (const part of rel.split("/")) {
    cur = path.join(cur, part);
    try {
      const st = await fsp.lstat(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) return null;
    } catch {
      try {
        await fsp.mkdir(cur, { mode: 0o755 });
      } catch {
        return null;
      }
    }
  }
  const realCwd = await fsp.realpath(cwd).catch(() => null);
  const real = await fsp.realpath(cur).catch(() => null);
  return realCwd && real && inside(realCwd, real) ? real : null;
}

const lastLine = (s: string) =>
  s
    .split("\n")
    .map((l) => l.replace(/[\u0000-\u001f\u007f]/g, "").trim())
    .filter(Boolean)
    .pop()
    ?.slice(0, 300) ?? "";

/** Runs one simulator step in this run's copy of the code at `cwd` */
export async function runSimStep(
  input: {
    cmd: string;
    wire: SimWire;
    cwd: string;
    say(line: string): void;
    signal: AbortSignal;
  },
  deps: SimRunDeps
): Promise<SimStepResult> {
  const { wire, signal } = input;
  const mac = deps.sims.macName();
  const s: Simctl = deps.sims.simctl;
  const step = (words: string) => input.say(`${SIM_LINE}${words}`);
  const check = () => {
    if (signal.aborted) throw new Stopped();
    const why = macSimWhyNot({
      macName: mac,
      commandsAllowed: deps.commandsAllowed(),
      simOn: deps.simOn(),
      platform: deps.platform(),
      chat: wire.chat,
      chatsOn: deps.chatsOn(),
    });
    if (why) throw new Refused(why);
  };
  const usage = (
    kind: UsageLine["kind"],
    device: { udid: string; name: string },
    extra: Partial<UsageLine> = {}
  ) =>
    deps.usage({
      at: deps.sims.now(),
      device: device.udid,
      name: device.name,
      who: wire.chat ? "chat" : "owner",
      client: null,
      via: "link",
      kind,
      n: 1,
      pipeline: wire.title,
      ...extra,
    });
  try {
    check();
    if (wire.kind === "install-in-simulator") {
      const rel = wire.app!;
      const app = await appInCopy(input.cwd, rel);
      if (!app) return { ok: false, error: SIM_WORDS.no_app(rel) };
      const info = await s.readAppInfo(app).catch(() => null);
      if (!info) return { ok: false, error: SIM_WORDS.not_sim_app(rel) };
      const platforms = info.CFBundleSupportedPlatforms;
      if (
        Array.isArray(platforms) &&
        platforms.length > 0 &&
        !platforms.includes("iPhoneSimulator")
      )
        return { ok: false, error: SIM_WORDS.not_sim_app(rel) };
      const bundle = wire.bundle_id ?? info.CFBundleIdentifier;
      if (!isBundleId(bundle))
        return { ok: false, error: SIM_WORDS.no_bundle(rel) };
      check();
      const made = await makeRunSim(
        {
          run: wire.run,
          step: input.cmd,
          device: wire.device!,
          title: wire.title,
        },
        deps.sims,
        step
      );
      if (!made.ok) return made;
      const device = { udid: made.rec.udid!, name: made.rec.name };
      if (made.made) usage("start", device);
      check();
      step(SIM_PROGRESS.installing(rel));
      const r = await s.install(device.udid, app);
      if (r.code !== 0) {
        const said = lastLine(r.stderr);
        if (said) input.say(said);
        return {
          ok: false,
          error: SIM_WORDS.install_failed(rel, made.rec.device),
        };
      }
      noteApp(deps.sims.dir, wire.run, bundle, appSchemes(info));
      usage("install", device, {
        run: input.cmd,
        app: path
          .basename(rel)
          .replace(/\.app$/, "")
          .slice(0, 60),
        bundle,
      });
      check();
      step(SIM_PROGRESS.opening(bundle));
      const opened = await s.launch(device.udid, bundle);
      if (opened.code !== 0) {
        const said = lastLine(opened.stderr);
        if (said) input.say(said);
        return { ok: false, error: SIM_WORDS.open_failed(bundle) };
      }
      usage("launch", device, { bundle });
      step(SIM_PROGRESS.opened(bundle));
      return { ok: true };
    }

    // screenshots
    const rec = runSimOf(deps.sims.dir, wire.run);
    if (!rec?.udid) return { ok: false, error: SIM_WORDS.no_install };
    const listed = (await s.list()).find((d) => d.udid === rec.udid);
    if (!listed || listed.state !== "booted")
      return { ok: false, error: SIM_WORDS.sim_gone };
    const shots = wire.shots ?? [];
    const rels = shotKeepPaths(wire.idx, shots);
    const folder = await shotsFolder(input.cwd, path.dirname(rels[0]));
    if (!folder) return { ok: false, error: SIM_WORDS.failed };
    for (let i = 0; i < shots.length; i++) {
      const shot = shots[i];
      check();
      step(SIM_PROGRESS.shot(i + 1, shots.length, shot.name));
      if (shot.open_url) {
        const scheme = urlScheme(shot.open_url) ?? "";
        if (
          scheme !== "http" &&
          scheme !== "https" &&
          !(rec.schemes ?? []).includes(scheme)
        )
          return { ok: false, error: SIM_WORDS.url_scheme(scheme) };
        const r = s.openUrl
          ? await s.openUrl(rec.udid, shot.open_url)
          : { code: 1, stderr: "" };
        if (r.code !== 0) {
          const said = lastLine(r.stderr);
          if (said) input.say(said);
          return { ok: false, error: SIM_WORDS.url_failed(shot.name) };
        }
      }
      if (shot.orientation) {
        step(SIM_PROGRESS.turning(shot.orientation));
        if (!(await deps.orient(rec.udid, shot.orientation).catch(() => false)))
          return { ok: false, error: SIM_WORDS.turn_failed(shot.name) };
        check();
      }
      await deps.sleep((shot.wait_seconds ?? SHOT_WAIT_DEFAULT) * 1000, signal);
      check();
      const file = path.join(folder, shotFileName(shot.name, i));
      await fsp.rm(file, { force: true }).catch(() => {});
      const r = await s.screenshot(rec.udid, "png", file);
      let good = false;
      try {
        const st = await fsp.lstat(file);
        if (r.code === 0 && st.isFile() && !st.isSymbolicLink()) {
          const fd = await fsp.open(file, "r");
          try {
            const head = Buffer.alloc(8);
            await fd.read(head, 0, 8, 0);
            good = head.equals(PNG);
          } finally {
            await fd.close();
          }
        }
      } catch {
        good = false;
      }
      if (!good) return { ok: false, error: SIM_WORDS.shot_failed(shot.name) };
    }
    usage(
      "screenshot",
      { udid: rec.udid, name: rec.name },
      { n: shots.length }
    );
    step(SIM_PROGRESS.took(shots.length));
    return { ok: true };
  } catch (error) {
    if (error instanceof Stopped)
      return { ok: false, error: SIM_WORDS.stopped };
    if (error instanceof Refused) return { ok: false, error: error.message };
    console.error("[pipelines] simulator step", input.cmd, error);
    return { ok: false, error: SIM_WORDS.failed };
  }
}

class Refused extends Error {}

export interface PoseRunDeps {
  sims: RunSimDeps;
  commandsAllowed(): boolean;
  simOn(): boolean;
  platform(): boolean;
  chatsOn(): boolean;
  usage(line: UsageLine): void;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /**
   * Puts the simulator in a pose the way the owner's pose button does
   * (lib/sim/session.ts); the plain reason when it can't
   */
  pose(
    udid: string,
    pose: ChatPose
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  /** The lit screen's picture as PNG bytes, or why there is none */
  shot(udid: string): Promise<Uint8Array | { error: string }>;
}

/** How long the screen is given to settle after each pose */
export const POSE_SETTLE_MS = 2000;

/**
 * Screenshots of this run's temporary simulator in each fold pose, named
 * by the pose, written inside the copy where the step's keep list names
 * them (so the command run keeps them like any other kept files)
 */
export async function runPoseStep(
  input: {
    cmd: string;
    wire: PoseWire;
    cwd: string;
    say(line: string): void;
    signal: AbortSignal;
  },
  deps: PoseRunDeps
): Promise<SimStepResult> {
  const { wire, signal } = input;
  const mac = deps.sims.macName();
  const s: Simctl = deps.sims.simctl;
  const step = (words: string) => input.say(`${SIM_LINE}${words}`);
  const check = () => {
    if (signal.aborted) throw new Stopped();
    const why = macSimWhyNot({
      macName: mac,
      commandsAllowed: deps.commandsAllowed(),
      simOn: deps.simOn(),
      platform: deps.platform(),
      chat: wire.chat,
      chatsOn: deps.chatsOn(),
    });
    if (why) throw new Refused(why);
  };
  try {
    check();
    const rec = runSimOf(deps.sims.dir, wire.run);
    if (!rec?.udid) return { ok: false, error: SIM_WORDS.no_install };
    const listed = (await s.list()).find((d) => d.udid === rec.udid);
    if (!listed || listed.state !== "booted")
      return { ok: false, error: SIM_WORDS.sim_gone };
    if (wire.bundle_id) {
      check();
      step(POSE_PROGRESS.opening(wire.bundle_id));
      if (!(await s.appInstalled(rec.udid, wire.bundle_id)))
        return { ok: false, error: POSE_WORDS.not_installed(wire.bundle_id) };
      const r = await s.launch(rec.udid, wire.bundle_id);
      if (r.code !== 0) {
        const said = lastLine(r.stderr);
        if (said) input.say(said);
        return { ok: false, error: POSE_WORDS.open_failed(wire.bundle_id) };
      }
    }
    if (wire.open_url) {
      check();
      const scheme = urlScheme(wire.open_url) ?? "";
      if (
        scheme !== "http" &&
        scheme !== "https" &&
        !(rec.schemes ?? []).includes(scheme)
      )
        return { ok: false, error: SIM_WORDS.url_scheme(scheme) };
      step(POSE_PROGRESS.opening(wire.open_url));
      const r = s.openUrl
        ? await s.openUrl(rec.udid, wire.open_url)
        : { code: 1, stderr: "" };
      if (r.code !== 0) {
        const said = lastLine(r.stderr);
        if (said) input.say(said);
        return { ok: false, error: POSE_WORDS.open_failed(wire.open_url) };
      }
    }
    const rels = poseKeep(wire);
    const folder = await shotsFolder(input.cwd, path.dirname(rels[0]));
    if (!folder) return { ok: false, error: SIM_WORDS.failed };
    for (let i = 0; i < wire.poses.length; i++) {
      const pose = wire.poses[i];
      check();
      step(POSE_PROGRESS.pose(i + 1, wire.poses.length, pose));
      const posed = await deps.pose(rec.udid, pose);
      if (!posed.ok) return posed;
      await deps.sleep(POSE_SETTLE_MS, signal);
      check();
      const shot = await deps.shot(rec.udid);
      if (!(shot instanceof Uint8Array))
        return { ok: false, error: shot.error || POSE_WORDS.shot_failed(pose) };
      const data = Buffer.from(shot);
      if (data.length < 8 || !data.subarray(0, 8).equals(PNG))
        return { ok: false, error: POSE_WORDS.shot_failed(pose) };
      const file = path.join(folder, poseFileName(pose, i));
      await fsp.rm(file, { force: true }).catch(() => {});
      await fsp.writeFile(file, data, { flag: "wx", mode: 0o644 });
    }
    deps.usage({
      at: deps.sims.now(),
      device: rec.udid,
      name: rec.name,
      who: wire.chat ? "chat" : "owner",
      client: null,
      via: "link",
      kind: "screenshot",
      n: wire.poses.length,
      pipeline: wire.title,
    });
    step(POSE_PROGRESS.took(wire.poses.length));
    return { ok: true };
  } catch (error) {
    if (error instanceof Stopped)
      return { ok: false, error: SIM_WORDS.stopped };
    if (error instanceof Refused) return { ok: false, error: error.message };
    console.error("[pipelines] pose step", input.cmd, error);
    return { ok: false, error: SIM_WORDS.failed };
  }
}

/** Waits, or ends as soon as the step is stopped */
export const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
