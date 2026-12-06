/**
 * The simulator steps of a saved pipeline, the pure parts: their fields as
 * the file holds them (checked one by one, like every other field), the
 * plain words the owner reads before approving or running one, the names
 * its screenshots are kept under, the step as the hub sends it to the Mac
 * (checked again there, field by field), the progress lines the Mac writes
 * and the hub reads back, every failure sentence, and who may run one where.
 *
 * install-in-simulator: the run makes its own temporary simulator of a
 * device type on the pipeline's Mac, installs the .app an earlier step built
 * in the run's one copy of the code, and opens it. screenshots: pictures of
 * that same simulator, kept with the run. The temporary simulator goes when
 * the run ends (lib/sim/run-sims.ts). Client-safe: no Node, no React.
 */

import { cleanKeepList } from "../commands/keep";
import { isBundleId } from "../sim/chat-types";
import {
  APP_PATH_MAX,
  DEVICE_NAME_MAX,
  OPEN_URL_MAX,
  PIPELINE_REFUSALS as R,
  PL_ID,
  SHOT_NAME_MAX,
  SHOT_ORIENTATIONS,
  SHOT_WAIT_DEFAULT,
  SHOT_WAIT_MAX,
  SHOTS_MAX,
  STEPS_MAX,
  isReserved,
  type PipelineStepDef,
  type ReservedKind,
  type ShotDef,
  type ShotOrientation,
} from "./types";

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** The fields each kind holds */
const FIELDS: Record<ReservedKind, readonly string[]> = {
  "install-in-simulator": ["app", "device", "bundle_id"],
  screenshots: ["shots"],
};
const ALL_FIELDS = ["app", "device", "bundle_id", "shots"];
const SHOT_KEYS = ["name", "wait_seconds", "open_url", "orientation"];

const DEVICE_CHARS = /^[\p{L}\p{N}][\p{L}\p{N} ().,+\-'’]*$/u;
const SHOT_CHARS = /^[\p{L}\p{N}][\p{L}\p{N} .,\-_()]*$/u;
const BLANK = /\p{Default_Ignorable_Code_Point}/u;

/** A link's scheme: letters first, then letters, digits, + . - */
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]{0,31}):([^]+)$/;
/**
 * Schemes that are never an app's own: what they open is the system's (a
 * call, a message, a store, Settings) or not a link at all
 */
const NOT_APP_SCHEMES = new Set([
  "javascript",
  "data",
  "file",
  "about",
  "blob",
  "vbscript",
  "ftp",
  "tel",
  "telprompt",
  "sms",
  "mailto",
  "facetime",
  "facetime-audio",
  "itms",
  "itms-apps",
  "itms-services",
  "itms-appss",
  "prefs",
  "app-prefs",
  "app-settings",
  "shortcuts",
  "x-apple-health",
  "maps",
  "music",
  "calshow",
  "x-web-search",
]);

export type SimFieldsCheck =
  | { ok: true; fields: Partial<PipelineStepDef> }
  | { ok: false; error: string; key: string };

const fail = (error: string, key: string): SimFieldsCheck => ({
  ok: false,
  error,
  key,
});

/** "build/App.app", checked like a path to keep, ending in .app; null when it isn't one */
export function cleanAppPath(v: unknown): string | null {
  if (typeof v !== "string" || v.length > APP_PATH_MAX) return null;
  const check = cleanKeepList([v]);
  if (!check.ok || check.paths.length !== 1) return null;
  const path = check.paths[0];
  const last = path.split("/").pop() ?? "";
  if (!last.endsWith(".app") || last.length <= 4) return null;
  return path;
}

/** A device type's name ("iPhone Duo"); null when it can't be one */
export function cleanDeviceName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if (!v || v.length > DEVICE_NAME_MAX) return null;
  if (v.trim() !== v || /\s\s/.test(v)) return null;
  if (!DEVICE_CHARS.test(v) || BLANK.test(v)) return null;
  return v;
}

/** An open_url's scheme, lowercased; null when it isn't a link */
export function urlScheme(url: string): string | null {
  const m = SCHEME.exec(url);
  return m ? m[1].toLowerCase() : null;
}

/**
 * A link to open before a screenshot: http or https with a host, or a
 * scheme that could be the app's own (the Mac checks the app declares it);
 * no spaces or control characters. null when it can't be one
 */
export function cleanOpenUrl(v: unknown): string | null {
  if (typeof v !== "string" || !v || v.length > OPEN_URL_MAX) return null;
  if (/[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v) || BLANK.test(v)) return null;
  const scheme = urlScheme(v);
  if (!scheme) return null;
  if (scheme === "http" || scheme === "https") {
    try {
      const u = new URL(v);
      return u.hostname ? v : null;
    } catch {
      return null;
    }
  }
  if (NOT_APP_SCHEMES.has(scheme) || scheme.startsWith("x-apple")) return null;
  return v;
}

/** A shot's name as the PNG's: lowercase letters, digits and dashes */
export function shotSlug(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, SHOT_NAME_MAX)
      .replace(/-+$/, "") || "shot"
  );
}

/** "02-settings.png": its place first, so no two are the same */
export const shotFileName = (name: string, i: number) =>
  `${String(i + 1).padStart(2, "0")}-${shotSlug(name)}.png`;

/** Where a screenshots step writes its pictures, inside the run's copy of the code */
export const SHOTS_DIR = ".agentos-screenshots";

/** The paths a screenshots step keeps, in order: one PNG per shot */
export const shotKeepPaths = (idx: number, shots: readonly ShotDef[]) =>
  shots.map(
    (s, i) => `${SHOTS_DIR}/step-${idx + 1}/${shotFileName(s.name, i)}`
  );

function cleanShots(v: unknown): SimFieldsCheck {
  if (!Array.isArray(v) || v.length === 0 || v.length > SHOTS_MAX)
    return fail(R.shots_missing, "shots");
  const shots: ShotDef[] = [];
  const slugs = new Set<string>();
  for (const raw of v) {
    if (!isObject(raw)) return fail(R.shot_object, "shots");
    for (const k of Object.keys(raw))
      if (!SHOT_KEYS.includes(k)) return fail(R.shot_key(k), "shots");
    const name = raw.name;
    if (
      typeof name !== "string" ||
      !name ||
      name.length > SHOT_NAME_MAX ||
      name.trim() !== name ||
      /\s\s/.test(name) ||
      !SHOT_CHARS.test(name) ||
      BLANK.test(name)
    )
      return fail(R.shot_name, "shots");
    const slug = shotSlug(name);
    if (slugs.has(slug)) return fail(R.shot_names, "shots");
    slugs.add(slug);
    const shot: ShotDef = { name };
    if (raw.wait_seconds !== undefined) {
      const w = raw.wait_seconds;
      if (
        typeof w !== "number" ||
        !Number.isInteger(w) ||
        w < 0 ||
        w > SHOT_WAIT_MAX
      )
        return fail(R.shot_wait, "shots");
      if (w !== SHOT_WAIT_DEFAULT) shot.wait_seconds = w;
    }
    if (raw.open_url !== undefined) {
      const url = cleanOpenUrl(raw.open_url);
      if (!url) return fail(R.open_url, "shots");
      shot.open_url = url;
    }
    if (raw.orientation !== undefined) {
      if (!(SHOT_ORIENTATIONS as readonly unknown[]).includes(raw.orientation))
        return fail(R.shot_orientation, "shots");
      shot.orientation = raw.orientation as ShotOrientation;
    }
    shots.push(shot);
  }
  return { ok: true, fields: { shots } };
}

/**
 * A simulator step's own fields, checked; the def it becomes leaves out
 * defaults. None at all: a step from before these steps ran, still valid,
 * that runs nothing
 */
export function cleanSimFields(
  value: Record<string, unknown>,
  kind: ReservedKind
): SimFieldsCheck {
  const own = FIELDS[kind];
  for (const key of ALL_FIELDS) {
    if (value[key] !== undefined && !own.includes(key))
      return fail(R.sim_key(key, kind), key);
  }
  if (own.every((k) => value[k] === undefined)) return { ok: true, fields: {} };
  if (kind === "screenshots") return cleanShots(value.shots);
  if (value.app === undefined) return fail(R.app_missing, "app");
  const app = cleanAppPath(value.app);
  if (!app) return fail(R.app_path, "app");
  if (value.device === undefined) return fail(R.device_missing, "device");
  const device = cleanDeviceName(value.device);
  if (!device) return fail(R.device_name, "device");
  const fields: Partial<PipelineStepDef> = { app, device };
  if (value.bundle_id !== undefined) {
    if (!isBundleId(value.bundle_id)) return fail(R.bundle_id, "bundle_id");
    fields.bundle_id = value.bundle_id;
  }
  return { ok: true, fields };
}

/** The fields as AgentOS writes them, in order */
export function serializeSimFields(
  s: PipelineStepDef
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (s.app !== undefined) out.app = s.app;
  if (s.device !== undefined) out.device = s.device;
  if (s.bundle_id !== undefined) out.bundle_id = s.bundle_id;
  if (s.shots !== undefined)
    out.shots = s.shots.map((shot) => {
      const o: Record<string, unknown> = { name: shot.name };
      if (
        shot.wait_seconds !== undefined &&
        shot.wait_seconds !== SHOT_WAIT_DEFAULT
      )
        o.wait_seconds = shot.wait_seconds;
      if (shot.open_url !== undefined) o.open_url = shot.open_url;
      if (shot.orientation !== undefined) o.orientation = shot.orientation;
      return o;
    });
  return out;
}

/** A simulator step with its fields: it runs. One that names only its kind doesn't */
export function isSimStep(s: PipelineStepDef): boolean {
  if (s.uses === "install-in-simulator") return !!s.app && !!s.device;
  if (s.uses === "screenshots") return !!s.shots && s.shots.length > 0;
  return false;
}

/** A step that runs nothing: one that names only its simulator kind */
export const isPlaceholder = (s: PipelineStepDef) =>
  s.uses !== undefined && !isSimStep(s);

export const hasSimSteps = (def: { steps: readonly PipelineStepDef[] }) =>
  def.steps.some(isSimStep);

/** The line of a step that names only its kind */
export const PLACEHOLDER_LINE =
  "It names only its kind, so nothing runs for it. Add its fields to run it.";

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * What a simulator step does, in the words the owner reads before
 * approving or running it: "Installs build/App.app in a temporary iPhone
 * Duo and opens it.", "Takes 3 screenshots: Home, Settings (opens
 * myapp://settings first), Search."
 */
export function simStepWords(s: PipelineStepDef): string {
  if (!isSimStep(s)) return PLACEHOLDER_LINE;
  if (s.uses === "install-in-simulator")
    return `Installs ${s.app} in a temporary ${s.device} and opens it${
      s.bundle_id ? ` as ${s.bundle_id}` : ""
    }.`;
  const shots = s.shots ?? [];
  const list = shots
    .map((shot) => {
      const first = [
        shot.orientation ? `held ${ORIENTATION_WORDS[shot.orientation]}` : "",
        shot.open_url ? `opens ${shot.open_url} first` : "",
      ].filter(Boolean);
      return first.length ? `${shot.name} (${first.join(", ")})` : shot.name;
    })
    .join(", ");
  return `Takes ${plural(shots.length, "screenshot", "screenshots")} of the temporary simulator: ${list}.`;
}

/** A shot's orientation, in words */
export const ORIENTATION_WORDS: Record<ShotOrientation, string> = {
  portrait: "upright",
  "landscape-left": "turned left",
  "landscape-right": "turned right",
};

/** The step holds a shot that turns the simulator (a Mac must name CAP_PIPE_TURN) */
export const turnsSimulator = (w: Pick<SimWire, "shots">) =>
  (w.shots ?? []).some((s) => s.orientation !== undefined);

/** Short, for a row: "Installs App.app", "Takes 3 screenshots" */
export function simStepShort(s: PipelineStepDef): string {
  if (!isSimStep(s)) return "Runs nothing";
  if (s.uses === "install-in-simulator")
    return `Installs ${(s.app ?? "").split("/").pop()} in a temporary ${s.device}`;
  return `Takes ${plural(s.shots?.length ?? 0, "screenshot", "screenshots")}`;
}

/** Its run's facts the step's line is said from */
interface SimRunFacts {
  state: string;
  endReason: string | null;
  error: string | null;
  machineName: string;
  offline: boolean;
  startedAt: number | null;
  endedAt: number | null;
  createdAt: number;
}

/**
 * A started simulator step's line, from its command run: a plain failure
 * reason as the Mac said it, never "Exited with code 1"
 */
export function simStepLine(s: PipelineStepDef, run: SimRunFacts): string {
  const on = run.machineName;
  switch (run.state) {
    case "queued":
      return `Waiting its turn on ${on}`;
    case "sending":
      return run.offline ? `${on} is offline.` : `Getting ready on ${on}`;
    case "running":
    case "waiting":
      return run.offline
        ? `${on} went offline. The step carries on there.`
        : s.uses === "install-in-simulator"
          ? `Installing in a temporary ${s.device} on ${on}`
          : `Taking screenshots on ${on}`;
    case "done":
      return s.uses === "install-in-simulator"
        ? `Installed ${s.app} in a temporary ${s.device} and opened it.`
        : `Took ${plural(s.shots?.length ?? 0, "screenshot", "screenshots")}.`;
    case "stopped":
      return "Cancelled";
  }
  switch (run.endReason) {
    case "timeout":
      return SIM_WORDS.timeout;
    case "lost":
      return "AgentOS lost track of it. The Mac may have restarted.";
  }
  return run.error ? run.error : SIM_WORDS.failed;
}

// ---- the hub's step to the Mac ----

/** What a simulator step's command run says it runs (never run by a shell on a Mac that can run the step) */
export const SIM_COMMAND: Record<ReservedKind, string> = {
  "install-in-simulator": ": install-in-simulator",
  screenshots: ": screenshots",
};

/** A simulator step's time limit, in minutes */
export const SIM_MINUTES: Record<ReservedKind, number> = {
  "install-in-simulator": 15,
  screenshots: 10,
};

/** The step as the hub sends it to the Mac, in the command run's prepare body */
export interface SimWire {
  v: 1;
  kind: ReservedKind;
  /** The pipeline run (pl_…): its temporary simulator is this run's */
  run: string;
  idx: number;
  /** A chat started the run: the Mac's "Let chats use the simulator" must be on */
  chat: boolean;
  /** For the simulator's Recent use: "Lint and build #4" */
  title: string;
  app?: string;
  device?: string;
  bundle_id?: string;
  shots?: ShotDef[];
}

const WIRE_KEYS = [
  "v",
  "kind",
  "run",
  "idx",
  "chat",
  "title",
  ...ALL_FIELDS,
] as const;
export const SIM_TITLE_MAX = 120;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

/** The wire for one step of a run */
export function simWireOf(
  step: PipelineStepDef,
  run: { id: string; idx: number; chat: boolean; title: string }
): SimWire | null {
  if (!isSimStep(step) || !step.uses) return null;
  return {
    v: 1,
    kind: step.uses,
    run: run.id,
    idx: run.idx,
    chat: run.chat,
    title: run.title.replace(CONTROL, "").trim().slice(0, SIM_TITLE_MAX),
    ...(serializeSimFields(step) as Partial<SimWire>),
  };
}

/** The Mac's reading of the wire: every field checked again; null when anything is off */
export function cleanSimWire(v: unknown): SimWire | null {
  if (!isObject(v)) return null;
  for (const k of Object.keys(v))
    if (!(WIRE_KEYS as readonly string[]).includes(k)) return null;
  if (v.v !== 1 || !isReserved(v.kind)) return null;
  if (typeof v.run !== "string" || !PL_ID.test(v.run)) return null;
  if (
    typeof v.idx !== "number" ||
    !Number.isInteger(v.idx) ||
    v.idx < 0 ||
    v.idx >= STEPS_MAX
  )
    return null;
  if (typeof v.chat !== "boolean") return null;
  if (typeof v.title !== "string" || v.title.length > SIM_TITLE_MAX * 4)
    return null;
  const fields = cleanSimFields(v, v.kind);
  if (!fields.ok) return null;
  const step: PipelineStepDef = {
    name: "Step",
    uses: v.kind,
    ...fields.fields,
  };
  if (!isSimStep(step)) return null;
  return {
    v: 1,
    kind: v.kind,
    run: v.run,
    idx: v.idx,
    chat: v.chat,
    title: v.title.replace(CONTROL, "").trim().slice(0, SIM_TITLE_MAX),
    ...(serializeSimFields(step) as Partial<SimWire>),
  };
}

/**
 * A command run's row holds its simulator step in its `task` field (a
 * command run's is otherwise ""), on the hub and on the Mac
 */
export const simTask = (sim: SimWire) => JSON.stringify({ sim });

export function simOfTask(task: string | null | undefined): SimWire | null {
  if (!task || !task.startsWith("{")) return null;
  try {
    return cleanSimWire((JSON.parse(task) as { sim?: unknown })?.sim);
  } catch {
    return null;
  }
}

/** The files a step's command run keeps: a screenshots step's PNGs */
export const simKeep = (w: Pick<SimWire, "kind" | "idx" | "shots">) =>
  w.kind === "screenshots" ? shotKeepPaths(w.idx, w.shots ?? []) : [];

/** The wire is that step, field for field (a machine's own project: its approved version's) */
export function sameSimStep(
  w: SimWire,
  step: PipelineStepDef | undefined
): boolean {
  if (!step || !isSimStep(step) || step.uses !== w.kind) return false;
  return (
    JSON.stringify(serializeSimFields(step)) ===
    JSON.stringify(serializeSimFields({ name: "", ...w, uses: w.kind }))
  );
}

// ---- progress, as the Mac writes it in the step's output ----

/** The start of every progress line the Mac writes */
export const SIM_LINE = "AgentOS: ";

export const SIM_PROGRESS = {
  creating: (device: string, os: string) =>
    `Creating a temporary ${device} (${os})`,
  starting: (device: string) => `Starting the temporary ${device}`,
  reusing: (device: string) => `Using this run's temporary ${device}`,
  installing: (app: string) => `Installing ${app}`,
  opening: (bundle: string) => `Opening ${bundle}`,
  opened: (bundle: string) => `Opened ${bundle}`,
  shot: (n: number, of: number, name: string) => `Shot ${n} of ${of}: ${name}`,
  turning: (how: ShotOrientation) =>
    `Holding the simulator ${ORIENTATION_WORDS[how]}`,
  took: (n: number) => `Took ${plural(n, "screenshot", "screenshots")}`,
} as const;

const PROGRESS = [
  /^Creating a temporary [^\n]{1,60} \([^\n]{1,40}\)$/,
  /^Starting the temporary [^\n]{1,60}$/,
  /^Using this run's temporary [^\n]{1,60}$/,
  /^Installing [^\n]{1,300}$/,
  /^Opening [^\n]{1,160}$/,
  /^Opened [^\n]{1,160}$/,
  /^Shot \d{1,2} of \d{1,2}: [^\n]{1,40}$/,
  /^Holding the simulator (upright|turned left|turned right)$/,
  /^Took \d{1,2} screenshots?$/,
];

/**
 * What a going simulator step is doing, from the newest of its output's
 * lines that is one of AgentOS's own progress lines; null when none is
 */
export function simDoingWords(lines: readonly string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.startsWith(SIM_LINE)) continue;
    const words = line.slice(SIM_LINE.length);
    if (PROGRESS.some((p) => p.test(words))) return words;
  }
  return null;
}

// ---- every failure, in plain words ----

export const SIM_WORDS = {
  not_linked:
    "Simulator steps run on a linked Mac. Set this pipeline's machine to one.",
  hub_off: "Simulator steps need iOS Simulator turned on in Settings, Labs.",
  no_sim: (m: string) =>
    `${m} can't run simulator steps. They need a Mac with Xcode, on an AgentOS updated to run them.`,
  chats_off: (m: string) =>
    `A chat started this run, and the owner hasn't let chats use the simulator on ${m}. They can turn it on in Settings, Machines, ${m}, iOS Simulator.`,
  mac_off: (m: string) =>
    `${m} hasn't heard that the simulator is on. Check that it shows as linked in Settings, Machines.`,
  commands_off: (m: string) => `Simulator steps need commands allowed on ${m}.`,
  no_device_type: (device: string, m: string) =>
    `There's no simulator device type called ${device} on ${m}, or no installed iOS has one. Check its name in Xcode.`,
  no_app: (app: string) =>
    `There's no app at ${app} in this run's copy of the code. Check the path, and that an earlier step built it.`,
  not_sim_app: (app: string) =>
    `${app} isn't an app for the simulator. Build it for the iOS simulator (an iphonesimulator build).`,
  no_bundle: (app: string) =>
    `${app} has no bundle id AgentOS can read. Add "bundle_id" to the step.`,
  limit: (m: string, most: number) =>
    `${m} is already running ${plural(most, "simulator", "simulators")}, the most the owner allows. Wait for one to stop, then run it again.`,
  create_failed: (device: string) =>
    `AgentOS couldn't make a temporary ${device}.`,
  start_failed: (device: string) => `The temporary ${device} didn't start.`,
  install_failed: (app: string, device: string) =>
    `The temporary ${device} didn't take ${app}. Check that an earlier step built it for the iOS simulator.`,
  open_failed: (bundle: string) => `${bundle} installed but didn't open.`,
  no_install:
    "No install-in-simulator step ran earlier in this run, so there's no simulator to take screenshots of.",
  sim_gone: "This run's temporary simulator is gone or stopped.",
  other_device: (device: string) =>
    `This run already made a temporary ${device}. A run makes one simulator.`,
  url_scheme: (scheme: string) =>
    `The app doesn't say it opens ${scheme} links, so AgentOS won't open one.`,
  url_failed: (name: string) =>
    `The simulator didn't open the link for ${name}.`,
  shot_failed: (name: string) =>
    `The simulator didn't give the screenshot ${name}.`,
  turn_failed: (name: string) =>
    `The simulator couldn't be turned for ${name}: Xcode's devicectl refused. Leave out "orientation", or check Xcode on the Mac.`,
  no_turn: (m: string) =>
    `${m} needs to update AgentOS before a screenshot can turn the simulator. It updates itself within a few minutes.`,
  timeout: "It took longer than its time limit.",
  stopped: "It was stopped.",
  failed: "Something went wrong on the Mac. Run it again.",
} as const;

/**
 * Whether a simulator step may run there, on the hub's side: a linked Mac
 * (never this server), iOS Simulator on here, the Mac says it can run them,
 * and, for a run a chat started, the hub's half of "Let chats use the
 * simulator" (the Mac checks its own half). Commands for that machine are
 * checked as for every step. null when it may
 */
export function hubSimWhyNot(w: {
  linked: boolean;
  machineName: string;
  simOn: boolean;
  /** The Mac named the capability */
  canRun: boolean;
  chat: boolean;
  /** The hub's half of "Let chats use the simulator" for that Mac */
  chatsAllowed: boolean;
}): string | null {
  if (!w.linked) return SIM_WORDS.not_linked;
  if (!w.simOn) return SIM_WORDS.hub_off;
  if (!w.canRun) return SIM_WORDS.no_sim(w.machineName);
  if (w.chat && !w.chatsAllowed) return SIM_WORDS.chats_off(w.machineName);
  return null;
}

/**
 * The Mac's own checks before a simulator step does anything: commands
 * allowed here, the hub said the simulator is on, and for a chat's run
 * this Mac's own half of "Let chats use the simulator". null when it may
 */
export function macSimWhyNot(w: {
  macName: string;
  commandsAllowed: boolean;
  simOn: boolean;
  platform: boolean;
  chat: boolean;
  chatsOn: boolean;
}): string | null {
  if (!w.commandsAllowed) return SIM_WORDS.commands_off(w.macName);
  if (!w.platform) return SIM_WORDS.no_sim(w.macName);
  if (!w.simOn) return SIM_WORDS.mac_off(w.macName);
  if (w.chat && !w.chatsOn) return SIM_WORDS.chats_off(w.macName);
  return null;
}
