/**
 * Whether this server can show a simulator, its name, and the one test
 * seam: AGENTOS_FAKE_SIM.
 *
 * AGENTOS_FAKE_SIM is the absolute path to a JSON file that stands in for
 * a Mac on a Linux test rig:
 *   {"name": "Mac Studio",
 *    "devices": [{"udid", "name", "runtime": "iOS 27.1", "state": "Booted",
 *                 "displays"?: [devicectl's display entries, see displays.ts],
 *                 "orientation"?: "works" | "fails" (devicectl's orientation
 *                   set; left out, it fails as an old Xcode's would),
 *                 "used"?: false (never started)}],
 *    "helper": ["/abs/path/fake-helper.mjs", "stream"],
 *    "still": "/abs/path/still.jpg",
 *    "deviceTypes"?: ["iPhone Duo", …], "runtimes"?: ["iOS 27.2"]}
 * It replaces only what would run on the Mac (xcrun simctl, the helper
 * build and the helper process); it changes no access check. Only whoever
 * starts the service sets its environment, and it runs nothing that person
 * couldn't run already. Read once; an invalid value is ignored with one
 * log line.
 */
import { spawn as nodeSpawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { UDID_RE } from "./protocol";

export interface FakeDevice {
  udid: string;
  name: string;
  runtime: string;
  state: string;
  /** What devicectl would list for its screens (lib/sim/displays.ts) */
  displays?: unknown[];
  /** devicectl's orientation set: turns the lit screens, or fails; left out, fails */
  orientation?: "works" | "fails";
  /** false: never started (no lastUsedAt); left out, it has been */
  used?: boolean;
  /** Made by the fake's simctl create: its device type */
  type?: string;
}

export interface FakeSim {
  name: string;
  devices: FakeDevice[];
  helper: string[];
  still: string;
  /** Device types every runtime has (a pipeline's simulator); a few iPhones when left out */
  deviceTypes?: string[];
  /** Runtimes installed beyond the devices' own ("iOS 27.2") */
  runtimes?: string[];
}

const shared = globalThis as typeof globalThis & {
  __agentosFakeSim?: FakeSim | null;
};

/** A regular file at an absolute path that others can't write */
function safeFile(p: unknown): p is string {
  if (typeof p !== "string" || !path.isAbsolute(p) || p.includes("\0"))
    return false;
  try {
    const st = fs.statSync(p);
    return st.isFile() && (st.mode & 0o002) === 0;
  } catch {
    return false;
  }
}

/** Pure apart from the file checks: the fake's description, or null */
export function readFakeSim(file: string | undefined): FakeSim | null {
  if (!file) return null;
  if (!safeFile(file)) return null;
  let v: unknown;
  try {
    v = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.name !== "string" || !o.name.trim()) return null;
  if (!Array.isArray(o.devices) || !Array.isArray(o.helper)) return null;
  if (o.helper.length < 1 || o.helper.length > 4) return null;
  if (!safeFile(o.helper[0])) return null;
  if (
    !o.helper
      .slice(1)
      .every((a) => typeof a === "string" && /^[a-z0-9]{1,20}$/.test(a))
  )
    return null;
  if (!safeFile(o.still)) return null;
  const devices: FakeDevice[] = [];
  for (const d of o.devices.slice(0, 20)) {
    if (!d || typeof d !== "object") return null;
    const x = d as Record<string, unknown>;
    if (
      typeof x.udid !== "string" ||
      !UDID_RE.test(x.udid) ||
      typeof x.name !== "string" ||
      typeof x.runtime !== "string" ||
      typeof x.state !== "string"
    )
      return null;
    devices.push({
      udid: x.udid,
      name: x.name.slice(0, 120),
      runtime: x.runtime.slice(0, 40),
      state: x.state,
      ...(Array.isArray(x.displays)
        ? { displays: x.displays.slice(0, 8) }
        : {}),
      ...(x.orientation === "works" || x.orientation === "fails"
        ? { orientation: x.orientation as "works" | "fails" }
        : {}),
      ...(x.used === false ? { used: false } : {}),
    });
  }
  const names = (v: unknown, re: RegExp) =>
    Array.isArray(v)
      ? v
          .filter((x): x is string => typeof x === "string" && re.test(x))
          .slice(0, 40)
      : undefined;
  const deviceTypes = names(
    o.deviceTypes,
    /^[A-Za-z0-9][A-Za-z0-9 ().-]{0,59}$/
  );
  const runtimes = names(o.runtimes, /^iOS \d{1,3}\.\d{1,3}$/);
  return {
    name: o.name.slice(0, 120),
    devices,
    helper: o.helper as string[],
    still: o.still as string,
    ...(deviceTypes ? { deviceTypes } : {}),
    ...(runtimes ? { runtimes } : {}),
  };
}

/** The rig's fake Mac, read once; null on a real server */
export function fakeSim(): FakeSim | null {
  if (shared.__agentosFakeSim !== undefined) return shared.__agentosFakeSim;
  const raw = process.env.AGENTOS_FAKE_SIM;
  const fake = readFakeSim(raw);
  if (raw && !fake)
    console.error(
      "[sim] AGENTOS_FAKE_SIM is set but isn't a valid description; ignored."
    );
  if (fake)
    console.log(
      "[sim] AGENTOS_FAKE_SIM is set: simulators here are simulated."
    );
  shared.__agentosFakeSim = fake;
  return fake;
}

/** This server can run a simulator: a Mac, or the rig's fake one */
export function simPlatform(): boolean {
  return process.platform === "darwin" || fakeSim() !== null;
}

/** What the owner calls this Mac */
export function macName(linkName?: string | null): string {
  const fake = fakeSim();
  if (fake) return fake.name;
  if (linkName && linkName.trim()) return linkName.trim().slice(0, 120);
  return (
    os
      .hostname()
      .replace(/\.local$/, "")
      .slice(0, 120) || "this Mac"
  );
}

/** AgentOS's own folder for the simulator: ${AGENT_OS_HOME}/sim (0700) */
export function simHome(): string {
  const home =
    process.env.AGENT_OS_HOME || path.join(os.homedir(), ".agent-os");
  const dir = path.join(home, "sim");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // best effort
  }
  return dir;
}

/** The fake's helper as a spawn: node runs the script, with the real args */
export function fakeSpawn(fake: FakeSim): typeof nodeSpawn {
  return ((_bin: string, args: readonly string[], opts: object) =>
    nodeSpawn(process.execPath, [...fake.helper, ...args], {
      ...(opts as object),
      cwd: path.dirname(fake.helper[0]),
    })) as unknown as typeof nodeSpawn;
}

/** Tests only */
export function resetFakeSim(value?: FakeSim | null): void {
  shared.__agentosFakeSim = value;
}
