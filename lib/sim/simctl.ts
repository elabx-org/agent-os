/**
 * The few `xcrun simctl` calls AgentOS makes: list, boot, wait for boot,
 * shut down, and a screenshot. Every one is execFile with fixed arguments
 * and a timeout, never a shell, and every UDID it is given was checked
 * against UDID_RE (the routes also check it is on this Mac's own list).
 * What simctl prints is read as data: capped and validated.
 *
 * On the test rig (AGENTOS_FAKE_SIM) an in-memory fake answers instead.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SimDeviceState } from "./protocol";
import { UDID_RE } from "./protocol";
import { fakeSim, type FakeSim } from "./platform";

export interface ListedDevice {
  udid: string;
  name: string;
  /** "iOS 27.1" */
  runtime: string;
  state: SimDeviceState;
  /** When it was last started (ms): simctl's lastBootedAt, or its start file */
  bootedAt?: number;
}

export interface RunResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

export interface Simctl {
  list(): Promise<ListedDevice[]>;
  boot(udid: string): Promise<RunResult>;
  bootstatus(udid: string): Promise<RunResult>;
  shutdown(udid: string): Promise<RunResult>;
  /** Writes a picture of the screen to file */
  screenshot(
    udid: string,
    type: "png" | "jpeg",
    file: string
  ): Promise<RunResult>;
}

export const DEVICES_MAX = 200;
const LIST_BYTES_MAX = 4 * 1024 * 1024;

/**
 * "com.apple.CoreSimulator.SimRuntime.iOS-27-1" → "iOS 27.1"; null when not
 * iOS. A build made for one device carries that device after the version
 * ("iOS-27-2-iPhone19-4", the iPhone Duo's in Xcode 27.2): still that iOS.
 */
export function runtimeLabel(key: string): string | null {
  const m =
    /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-(\d{1,3})-(\d{1,3})(?:-(\d{1,3}))?(?:-[A-Za-z][A-Za-z0-9]{0,23}(?:-\d{1,3})?)?$/.exec(
      key
    );
  if (!m) return null;
  return `iOS ${m[1]}.${m[2]}${m[3] ? `.${m[3]}` : ""}`;
}

export function deviceState(s: unknown): SimDeviceState {
  switch (s) {
    case "Booted":
      return "booted";
    case "Booting":
      return "booting";
    case "Shutdown":
      return "shutdown";
    default:
      return "other";
  }
}

function versionKey(runtime: string): number[] {
  return runtime
    .replace(/^iOS /, "")
    .split(".")
    .map((n) => Number(n) || 0);
}

/**
 * `xcrun simctl list devices available --json` as data: iOS devices only,
 * each checked, at most DEVICES_MAX, booted first, then newest iOS, then name
 */
export function parseDevices(
  json: unknown,
  bootedAtOf: (udid: string, dataPath: string) => number | undefined = () =>
    undefined
): ListedDevice[] {
  if (!json || typeof json !== "object") return [];
  const byRuntime = (json as { devices?: unknown }).devices;
  if (!byRuntime || typeof byRuntime !== "object" || Array.isArray(byRuntime))
    return [];
  const out: ListedDevice[] = [];
  for (const [key, list] of Object.entries(
    byRuntime as Record<string, unknown>
  )) {
    const runtime = runtimeLabel(key);
    if (!runtime || !Array.isArray(list)) continue;
    for (const d of list) {
      if (out.length >= DEVICES_MAX) break;
      if (!d || typeof d !== "object") continue;
      const o = d as Record<string, unknown>;
      if (typeof o.udid !== "string" || !UDID_RE.test(o.udid)) continue;
      if (typeof o.name !== "string" || !o.name.trim()) continue;
      if (o.isAvailable === false) continue;
      if (out.some((x) => x.udid === o.udid)) continue;
      const state = deviceState(o.state);
      const said =
        typeof o.lastBootedAt === "string" && o.lastBootedAt.length <= 40
          ? Date.parse(o.lastBootedAt)
          : NaN;
      // Xcode 27.2 doesn't say: the device's own start file does
      const bootedAt = Number.isFinite(said)
        ? said
        : state !== "shutdown" && typeof o.dataPath === "string"
          ? bootedAtOf(o.udid, o.dataPath)
          : undefined;
      out.push({
        udid: o.udid,
        name: o.name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120),
        runtime,
        state,
        ...(bootedAt !== undefined && Number.isFinite(bootedAt)
          ? { bootedAt }
          : {}),
      });
    }
  }
  const rank = (s: SimDeviceState) =>
    s === "booted" ? 0 : s === "booting" ? 1 : 2;
  return out.sort((a, b) => {
    if (rank(a.state) !== rank(b.state)) return rank(a.state) - rank(b.state);
    const va = versionKey(a.runtime);
    const vb = versionKey(b.runtime);
    for (let i = 0; i < Math.max(va.length, vb.length); i++) {
      if ((va[i] ?? 0) !== (vb[i] ?? 0)) return (vb[i] ?? 0) - (va[i] ?? 0);
    }
    return a.name.localeCompare(b.name);
  });
}

/**
 * When a running simulator was started (ms): the time CoreSimulator wrote
 * the file it starts the device's launchd from. It is written once per
 * start, while `simctl boot` runs, and not touched again (checked on Xcode
 * 27.2). Only a path that is this device's own data folder is looked at
 */
export function bootFileTime(
  udid: string,
  dataPath: string
): number | undefined {
  if (!UDID_RE.test(udid) || dataPath.length > 1024) return undefined;
  if (!path.isAbsolute(dataPath) || dataPath.includes("\0")) return undefined;
  if (path.normalize(dataPath) !== dataPath.replace(/\/+$/, ""))
    return undefined;
  if (!dataPath.replace(/\/+$/, "").endsWith(`/${udid}/data`)) return undefined;
  try {
    const st = fs.lstatSync(
      path.join(dataPath, "var", "run", "launchd_bootstrap.plist")
    );
    return st.isFile() ? st.mtimeMs : undefined;
  } catch {
    return undefined;
  }
}

type Exec = (args: string[], timeoutMs: number) => Promise<RunResult>;

function realExec(developerDir: string | null): Exec {
  return (args, timeoutMs) =>
    new Promise((resolve) => {
      const env: Record<string, string> = {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: os.homedir(),
      };
      if (developerDir) env.DEVELOPER_DIR = developerDir;
      execFile(
        "xcrun",
        ["simctl", ...args],
        {
          env: env as unknown as NodeJS.ProcessEnv,
          timeout: timeoutMs,
          encoding: "buffer",
          maxBuffer: LIST_BYTES_MAX,
          shell: false,
        },
        (err, stdout, stderr) => {
          const e = err as { code?: unknown } | null;
          resolve({
            code: err ? (typeof e?.code === "number" ? e.code : null) : 0,
            stdout: Buffer.from(stdout ?? []),
            stderr: Buffer.from(stderr ?? [])
              .toString("utf8")
              .slice(-2000),
          });
        }
      );
    });
}

function checked(udid: string): string {
  if (!UDID_RE.test(udid)) throw new RangeError("not a simulator id");
  return udid;
}

/** simctl through execFile, for a Mac */
export function realSimctl(developerDir: string | null = null): Simctl {
  const exec = realExec(developerDir);
  return {
    async list() {
      const r = await exec(["list", "devices", "available", "--json"], 10_000);
      if (r.code !== 0) return [];
      try {
        return parseDevices(
          JSON.parse(r.stdout.toString("utf8")),
          bootFileTime
        );
      } catch {
        return [];
      }
    },
    boot: (udid) => exec(["boot", checked(udid)], 30_000),
    bootstatus: (udid) => exec(["bootstatus", checked(udid)], 120_000),
    shutdown: (udid) => exec(["shutdown", checked(udid)], 30_000),
    screenshot: (udid, type, file) =>
      exec(["io", checked(udid), "screenshot", `--type=${type}`, file], 10_000),
  };
}

const ok = (): RunResult => ({ code: 0, stdout: Buffer.alloc(0), stderr: "" });
const fail = (text: string): RunResult => ({
  code: 1,
  stdout: Buffer.alloc(0),
  stderr: text,
});

/** The rig's in-memory simulators (AGENTOS_FAKE_SIM) */
export function fakeSimctl(fake: FakeSim, bootMs = 300): Simctl {
  const devices = fake.devices;
  const find = (udid: string) => devices.find((d) => d.udid === udid);
  /** lastBootedAt: booted when the fake was made, or by its own boot */
  const bootedAt = new Map<string, number>();
  for (const d of devices)
    if (d.state === "Booted") bootedAt.set(d.udid, Date.now());
  return {
    async list() {
      return devices.map((d) => ({
        udid: d.udid,
        name: d.name,
        runtime: d.runtime,
        state: deviceState(d.state),
        ...(bootedAt.has(d.udid) ? { bootedAt: bootedAt.get(d.udid) } : {}),
      }));
    },
    async boot(udid) {
      const d = find(checked(udid));
      if (!d) return fail("Invalid device");
      if (d.state === "Booted")
        return fail("Unable to boot device in current state: Booted");
      d.state = "Booting";
      bootedAt.set(d.udid, Date.now());
      setTimeout(() => {
        if (d.state === "Booting") d.state = "Booted";
      }, bootMs).unref?.();
      return ok();
    },
    async bootstatus(udid) {
      const d = find(checked(udid));
      if (!d) return fail("Invalid device");
      const end = Date.now() + 5000;
      while (d.state === "Booting" && Date.now() < end)
        await new Promise((r) => setTimeout(r, 50));
      return d.state === "Booted" ? ok() : fail("not booted");
    },
    async shutdown(udid) {
      const d = find(checked(udid));
      if (!d) return fail("Invalid device");
      d.state = "Shutdown";
      return ok();
    },
    async screenshot(udid, _type, file) {
      const d = find(checked(udid));
      if (!d || d.state !== "Booted") return fail("Device not booted");
      fs.copyFileSync(fake.still, file);
      return ok();
    },
  };
}

const shared = globalThis as typeof globalThis & {
  __agentosSimctl?: { simctl: Simctl; dev: string | null };
  __agentosSimList?: { at: number; list: Promise<ListedDevice[]> };
};

/** The simctl for this server: the rig's fake, or the real one */
export function simctl(developerDir: string | null = null): Simctl {
  const cur = shared.__agentosSimctl;
  if (cur && (cur.dev === developerDir || fakeSim())) return cur.simctl;
  const fake = fakeSim();
  const s = fake ? fakeSimctl(fake) : realSimctl(developerDir);
  shared.__agentosSimctl = { simctl: s, dev: developerDir };
  return s;
}

/** The device list, shared for 2 s across callers */
export function listDevices(maxAgeMs = 2000): Promise<ListedDevice[]> {
  const c = shared.__agentosSimList;
  if (c && Date.now() - c.at < maxAgeMs) return c.list;
  const list = simctl()
    .list()
    .catch(() => [] as ListedDevice[]);
  shared.__agentosSimList = { at: Date.now(), list };
  return list;
}

/** After a boot or shutdown: the next read asks simctl again */
export function forgetDeviceList(): void {
  shared.__agentosSimList = undefined;
}

/** Tests only */
export function setSimctl(s: Simctl | null): void {
  shared.__agentosSimctl = s ? { simctl: s, dev: null } : undefined;
  shared.__agentosSimList = undefined;
}
