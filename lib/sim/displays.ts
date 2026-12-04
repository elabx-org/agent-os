/**
 * Which of a simulator's screens is live, and how it is turned, from
 * `xcrun devicectl device info displays`. The iPhone Duo has two main
 * screens and only one is lit at a time (outer closed, inner open); every
 * other simulator has one. Like lib/sim/simctl.ts: execFile with fixed
 * arguments, a fixed PATH and a timeout, never a shell, the UDID checked
 * against UDID_RE, and what it writes read as capped data. Any failure is
 * null, and the session keeps today's choice.
 *
 * On the test rig (AGENTOS_FAKE_SIM) a device's optional "displays" list
 * answers instead.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Turn } from "./client/input";
import { fakeSim, simHome } from "./platform";
import { UDID_RE } from "./protocol";

export interface SimDisplay {
  /** The helper's screen id */
  id: number;
  active: boolean;
  primary: boolean;
  /** Quarter turns clockwise that stand its picture upright */
  turn: Turn;
  width: number;
  height: number;
}

export const DISPLAYS_MAX = 8;
const JSON_BYTES_MAX = 256 * 1024;
const TIMEOUT_MS = 5000;

const TURNS: Record<string, Turn> = { rot0: 0, rot90: 1, rot180: 2, rot270: 3 };

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const size = (v: unknown): [number, number] | null =>
  Array.isArray(v) &&
  v.length === 2 &&
  v.every((n) => Number.isInteger(n) && n > 0 && n <= 20000)
    ? [v[0] as number, v[1] as number]
    : null;

/** The ways a device can be held, by quarter turns clockwise; an iPhone has no upside-down */
const HELD = ["turn-portrait", "turn-right", null, "turn-left"] as const;
export type HeldButton = "turn-portrait" | "turn-right" | "turn-left";
export const HELD_BUTTONS: readonly HeldButton[] = [
  "turn-portrait",
  "turn-right",
  "turn-left",
];

/**
 * The way to hold the device after a quarter turn left or right from how the
 * lit screen shows it now. A turn that would land upside down goes on to the
 * other side. A foldable's inner screen (the one that isn't primary) reads a
 * quarter turn on from its outer one: measured on the iPhone Duo, Xcode 27.2.
 */
export function heldAfter(
  screen: Pick<SimDisplay, "turn" | "primary"> | null,
  direction: "left" | "right"
): HeldButton {
  const by = direction === "right" ? 1 : 3;
  const inner = screen && !screen.primary ? 1 : 0;
  let at = (((screen?.turn ?? 0) - inner + 4) % 4) + by;
  if (!HELD[at % 4]) at += by;
  return HELD[at % 4] as HeldButton;
}

/** One display as devicectl writes it, or null */
export function parseDisplay(v: unknown): SimDisplay | null {
  if (!isObj(v)) return null;
  const id = v.displayId;
  if (
    !Number.isInteger(id) ||
    (id as number) < 0 ||
    (id as number) > 0x7fffffff
  )
    return null;
  if (typeof v.active !== "boolean") return null;
  const o = v.currentOrientation;
  const turn = typeof o === "string" && o in TURNS ? TURNS[o] : 0;
  const bounds = Array.isArray(v.bounds) ? size(v.bounds[1]) : null;
  const [width, height] = size(v.nativeSize) ?? bounds ?? [0, 0];
  return {
    id: id as number,
    active: v.active,
    primary: v.primary === true,
    turn,
    width,
    height,
  };
}

/** devicectl's JSON output: its displays, or null when it isn't that shape */
export function parseDisplays(json: unknown): SimDisplay[] | null {
  if (!isObj(json) || !isObj(json.result)) return null;
  const list = json.result.displays;
  if (!Array.isArray(list)) return null;
  return parseDisplayList(list);
}

/** A list of devicectl display entries; unreadable ones and repeats are dropped */
export function parseDisplayList(list: unknown[]): SimDisplay[] {
  const out: SimDisplay[] = [];
  for (const d of list.slice(0, DISPLAYS_MAX)) {
    const p = parseDisplay(d);
    if (p && !out.some((x) => x.id === p.id)) out.push(p);
  }
  return out;
}

/**
 * The screen to stream: the one that is lit; of several lit, the primary
 * one. null when that isn't clear (the helper then picks as before).
 */
export function pickDisplay(displays: SimDisplay[] | null): SimDisplay | null {
  if (!displays) return null;
  const lit = displays.filter((d) => d.active);
  if (lit.length === 1) return lit[0];
  const primary = lit.filter((d) => d.primary);
  return primary.length === 1 ? primary[0] : null;
}

function realDisplays(
  udid: string,
  developerDir: string | null
): Promise<SimDisplay[] | null> {
  let dir: string;
  try {
    const tmp = path.join(simHome(), "tmp");
    fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
    // mkdtemp makes it 0700
    dir = fs.mkdtempSync(path.join(tmp, "displays-"));
  } catch {
    return Promise.resolve(null);
  }
  const file = path.join(dir, "displays.json");
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: os.homedir(),
  };
  if (developerDir) env.DEVELOPER_DIR = developerDir;
  return new Promise<SimDisplay[] | null>((resolve) => {
    execFile(
      "xcrun",
      [
        "devicectl",
        "device",
        "info",
        "displays",
        "--device",
        udid,
        "--quiet",
        "--json-output",
        file,
      ],
      {
        env: env as unknown as NodeJS.ProcessEnv,
        timeout: TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        shell: false,
      },
      (err) => {
        if (err) return resolve(null);
        try {
          const st = fs.lstatSync(file);
          if (!st.isFile() || st.size === 0 || st.size > JSON_BYTES_MAX)
            return resolve(null);
          resolve(parseDisplays(JSON.parse(fs.readFileSync(file, "utf8"))));
        } catch {
          resolve(null);
        }
      }
    );
  }).finally(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  });
}

/**
 * A simulator's screens; null when devicectl is missing, fails or says
 * something unreadable
 */
export async function readDisplays(
  udid: string,
  developerDir: string | null = null
): Promise<SimDisplay[] | null> {
  if (!UDID_RE.test(udid)) return null;
  const fake = fakeSim();
  if (fake) {
    const d = fake.devices.find((x) => x.udid === udid);
    return d?.displays ? parseDisplayList(d.displays) : null;
  }
  return realDisplays(udid, developerDir);
}

/** Closed, Book and Open: a foldable's poses */
export const isPoseButton = (b: string): boolean => b.startsWith("pose-");

/**
 * Whether a device with this many screens (as devicectl last listed them)
 * can take a pose: only one with two or more, the iPhone Duo. Unknown
 * (devicectl missing or failing) leaves it to what the helper offers.
 */
export function mayFold(screens: number | null): boolean {
  return screens === null || screens >= 2;
}
