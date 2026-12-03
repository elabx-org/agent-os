/**
 * Turns a simulator itself a quarter turn, the way Device Hub's rotate
 * buttons do: `xcrun devicectl device orientation rotate`. What then turns
 * on screen is the simulator's own business (an iPhone's home screen stays
 * upright). Like lib/sim/displays.ts: execFile with fixed arguments, a
 * checked udid and a small environment.
 */
import { execFile } from "node:child_process";
import os from "node:os";
import { fakeSim } from "./platform";
import { UDID_RE } from "./protocol";

export const SIM_ROTATIONS = ["left", "right"] as const;
export type SimRotation = (typeof SIM_ROTATIONS)[number];

const TIMEOUT_MS = 8000;

/** The exact arguments to xcrun */
export function rotateArgs(udid: string, direction: SimRotation): string[] {
  if (!UDID_RE.test(udid)) throw new Error("bad udid");
  if (!SIM_ROTATIONS.includes(direction)) throw new Error("bad direction");
  return [
    "devicectl",
    "device",
    "orientation",
    "rotate",
    "--device",
    udid,
    direction,
    "--quiet",
  ];
}

/** True when the simulator took the turn */
export async function rotateDevice(
  udid: string,
  direction: SimRotation,
  developerDir: string | null = null
): Promise<boolean> {
  let args: string[];
  try {
    args = rotateArgs(udid, direction);
  } catch {
    return false;
  }
  const fake = fakeSim();
  if (fake) return fake.devices.some((d) => d.udid === udid);
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: os.homedir(),
  };
  if (developerDir) env.DEVELOPER_DIR = developerDir;
  return new Promise<boolean>((resolve) => {
    execFile(
      "xcrun",
      args,
      {
        env: env as unknown as NodeJS.ProcessEnv,
        timeout: TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        shell: false,
      },
      (err) => resolve(!err)
    );
  });
}
