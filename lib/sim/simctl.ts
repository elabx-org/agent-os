/**
 * The few `xcrun simctl` calls AgentOS makes: list, boot, wait for boot,
 * shut down, and a screenshot; for a pipeline's temporary simulator
 * (lib/sim/run-sims.ts) and a chat's (lib/sim/chat-temp.ts) also the
 * runtimes, create, delete and openurl. Every one is execFile with fixed arguments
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
  /**
   * Ever started: simctl's lastUsedAt is there, or it runs now. The
   * simulators Xcode installs and nobody started have no lastUsedAt
   * (Xcode 27.2), and Xcode's Device Hub leaves them out
   */
  used: boolean;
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
  /** Installs an app folder (an absolute path ending .app) on a booted device */
  install(udid: string, appPath: string): Promise<RunResult>;
  /** Opens an installed app by its bundle id */
  launch(udid: string, bundleId: string): Promise<RunResult>;
  /** Whether an app with this bundle id is installed (exit 0) */
  appInstalled(udid: string, bundleId: string): Promise<boolean>;
  /** An app folder's Info.plist as data; null when unreadable */
  readAppInfo(appPath: string): Promise<Record<string, unknown> | null>;
  /** Where an installed app's folder is (an absolute .app path); null when not installed */
  appContainer?(udid: string, bundleId: string): Promise<string | null>;
  /** The installed iOS runtimes and the device types each has (pipelines' simulators) */
  runtimes?(): Promise<SimRuntime[]>;
  /** Makes a simulator (a pipeline run's own); its UDID on stdout */
  create?(name: string, typeId: string, runtimeId: string): Promise<RunResult>;
  /** Deletes a simulator (only ever a pipeline run's or a chat's temporary one) */
  remove?(udid: string): Promise<RunResult>;
  /** Opens a link in a booted simulator */
  openUrl?(udid: string, url: string): Promise<RunResult>;
}

/**
 * The main screen's id from simctl's "Cannot choose between 2 displays" answer
 * (its lines read "--display=1  LCD (primary) 1398x2034"); null when it said
 * something else.
 */
export function primaryDisplay(said: string): string | null {
  if (!/Cannot choose between \d+ displays/.test(said)) return null;
  const lines = [...said.matchAll(/--display=(\d{1,4})\s+([^\n]*)/g)];
  if (lines.length === 0) return null;
  const main = lines.find((m) => /\(primary\)/.test(m[2]));
  return (main ?? lines[0])[1];
}

/** An installed iOS runtime and the device types it can make */
export interface SimRuntime {
  /** "com.apple.CoreSimulator.SimRuntime.iOS-27-1" */
  id: string;
  /** "iOS 27.1" */
  label: string;
  deviceTypes: { id: string; name: string }[];
}

const DEVICE_TYPE_ID =
  /^com\.apple\.CoreSimulator\.SimDeviceType\.[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

/**
 * A pipeline run's temporary simulator's name: "AgentOS run 1a2b3c 9f8e".
 * It never starts with "-", so simctl never reads it as an option
 */
export const TEMP_SIM_NAME = /^AgentOS run [0-9a-f]{6,12} [0-9a-f]{4}$/;

/**
 * A chat's temporary simulator's name, made when the owner chose "A
 * temporary simulator" for it (lib/sim/chat-temp.ts): "AgentOS chat 1a2b3c 9f8e"
 */
export const CHAT_SIM_NAME = /^AgentOS chat [0-9a-f]{6,12} [0-9a-f]{4}$/;

/** A name AgentOS may give a simulator it makes */
const madeName = (name: string) =>
  TEMP_SIM_NAME.test(name) || CHAT_SIM_NAME.test(name);

/**
 * `xcrun simctl list runtimes --json` as data: available iOS runtimes, each
 * id checked, with the device types each supports, newest first
 */
export function parseRuntimes(json: unknown): SimRuntime[] {
  if (!json || typeof json !== "object") return [];
  const list = (json as { runtimes?: unknown }).runtimes;
  if (!Array.isArray(list)) return [];
  const out: SimRuntime[] = [];
  for (const r of list.slice(0, 100)) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    if (typeof o.identifier !== "string" || o.isAvailable === false) continue;
    const label = runtimeLabel(o.identifier);
    if (!label || out.some((x) => x.id === o.identifier)) continue;
    const types: SimRuntime["deviceTypes"] = [];
    if (Array.isArray(o.supportedDeviceTypes)) {
      for (const t of o.supportedDeviceTypes.slice(0, 200)) {
        if (!t || typeof t !== "object") continue;
        const x = t as Record<string, unknown>;
        if (
          typeof x.identifier !== "string" ||
          !DEVICE_TYPE_ID.test(x.identifier) ||
          typeof x.name !== "string" ||
          !x.name.trim() ||
          x.name.length > 120
        )
          continue;
        types.push({
          id: x.identifier,
          name: x.name.replace(/[\u0000-\u001f\u007f]/g, ""),
        });
      }
    }
    out.push({ id: o.identifier, label, deviceTypes: types });
  }
  return out.sort((a, b) => {
    const va = versionKey(a.label);
    const vb = versionKey(b.label);
    for (let i = 0; i < Math.max(va.length, vb.length); i++)
      if ((va[i] ?? 0) !== (vb[i] ?? 0)) return (vb[i] ?? 0) - (va[i] ?? 0);
    return 0;
  });
}

/**
 * The newest installed runtime that has a device type of this name (any
 * case), and that type; null when none has
 */
export function pickRuntime(
  runtimes: readonly SimRuntime[],
  deviceName: string
): { runtime: SimRuntime; type: { id: string; name: string } } | null {
  const want = deviceName.trim().toLowerCase();
  for (const runtime of runtimes) {
    const type = runtime.deviceTypes.find((t) => t.name.toLowerCase() === want);
    if (type) return { runtime, type };
  }
  return null;
}

/** The UDID simctl create printed; null when it isn't one */
export function createdUdid(stdout: Buffer): string | null {
  if (stdout.length > 200) return null;
  const id = stdout.toString("utf8").trim();
  return UDID_RE.test(id) ? id : null;
}

/** A link for openurl: never read as an option */
function checkedUrl(url: string): string {
  if (!/^[A-Za-z][A-Za-z0-9+.-]{0,31}:/.test(url) || url.length > 2000)
    throw new RangeError("not a link");
  if (/[\s\u0000-\u001f\u007f]/.test(url)) throw new RangeError("not a link");
  return url;
}

/** simctl's answer as an app folder's path, or null when it isn't one */
export function appFolderOf(stdout: Buffer): string | null {
  if (stdout.length > 4096) return null;
  const p = stdout.toString("utf8").trim();
  if (!p || p.includes("\n")) return null;
  try {
    return checkedApp(p);
  } catch {
    return null;
  }
}

/** Install, open and what an app says it is: the chat tools (lib/sim/chat-install.ts) */
export const INSTALL_MS = 300_000;
export const LAUNCH_MS = 30_000;
export const APP_INFO_MAX = 1024 * 1024;
const BUNDLE_ARG =
  /^[A-Za-z0-9][A-Za-z0-9-]{0,62}(\.[A-Za-z0-9-]{1,63}){1,20}$/;

function checkedBundle(id: string): string {
  if (id.length > 155 || !BUNDLE_ARG.test(id))
    throw new RangeError("not a bundle id");
  return id;
}

/** An app folder: absolute, no NUL, ends .app (it never starts with "-") */
function checkedApp(p: string): string {
  if (!path.isAbsolute(p) || p.includes("\0") || !p.endsWith(".app"))
    throw new RangeError("not an app folder");
  return p;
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
        used: typeof o.lastUsedAt === "string" || state !== "shutdown",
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

export type Exec = (args: string[], timeoutMs: number) => Promise<RunResult>;

/** plutil, for an app's Info.plist (Apple's own tool at its fixed path) */
export type PlistExec = (args: string[]) => Promise<RunResult>;

function realPlutil(): PlistExec {
  return (args) =>
    new Promise((resolve) => {
      execFile(
        "/usr/bin/plutil",
        args,
        {
          env: {
            PATH: "/usr/bin:/bin",
            HOME: os.homedir(),
          } as unknown as NodeJS.ProcessEnv,
          timeout: 5000,
          encoding: "buffer",
          maxBuffer: APP_INFO_MAX,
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

/** simctl through execFile, for a Mac (tests pass their own exec) */
export function realSimctl(
  developerDir: string | null = null,
  exec: Exec = realExec(developerDir),
  plutil: PlistExec = realPlutil()
): Simctl {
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
    screenshot: async (udid, type, file) => {
      const args = ["io", checked(udid), "screenshot", `--type=${type}`];
      const first = await exec([...args, file], 10_000);
      if (first.code === 0) return first;
      // A device with two screens (an iPhone Duo): simctl wants to be told which
      const display = primaryDisplay(first.stderr);
      if (display === null) return first;
      return exec([...args, `--display=${display}`, file], 10_000);
    },
    install: async (udid, appPath) =>
      exec(["install", checked(udid), checkedApp(appPath)], INSTALL_MS),
    launch: async (udid, bundleId) =>
      exec(["launch", checked(udid), checkedBundle(bundleId)], LAUNCH_MS),
    appInstalled: async (udid, bundleId) =>
      (
        await exec(
          ["get_app_container", checked(udid), checkedBundle(bundleId), "app"],
          10_000
        )
      ).code === 0,
    async readAppInfo(appPath) {
      // An absolute path: never read as one of plutil's options
      const r = await plutil([
        "-convert",
        "json",
        "-o",
        "-",
        path.join(checkedApp(appPath), "Info.plist"),
      ]);
      if (r.code !== 0 || r.stdout.length > APP_INFO_MAX) return null;
      try {
        const v = JSON.parse(r.stdout.toString("utf8"));
        return v && typeof v === "object" && !Array.isArray(v) ? v : null;
      } catch {
        return null;
      }
    },
    async appContainer(udid, bundleId) {
      const r = await exec(
        ["get_app_container", checked(udid), checkedBundle(bundleId), "app"],
        10_000
      );
      return r.code === 0 ? appFolderOf(r.stdout) : null;
    },
    async runtimes() {
      const r = await exec(["list", "runtimes", "available", "--json"], 15_000);
      if (r.code !== 0) return [];
      try {
        return parseRuntimes(JSON.parse(r.stdout.toString("utf8")));
      } catch {
        return [];
      }
    },
    create: async (name, typeId, runtimeId) => {
      if (
        !madeName(name) ||
        !DEVICE_TYPE_ID.test(typeId) ||
        !runtimeLabel(runtimeId)
      )
        throw new RangeError("not a temporary simulator");
      return exec(["create", name, typeId, runtimeId], 60_000);
    },
    remove: (udid) => exec(["delete", checked(udid)], 60_000),
    openUrl: (udid, url) =>
      exec(["openurl", checked(udid), checkedUrl(url)], LAUNCH_MS),
  };
}

const ok = (): RunResult => ({ code: 0, stdout: Buffer.alloc(0), stderr: "" });
const fail = (text: string): RunResult => ({
  code: 1,
  stdout: Buffer.alloc(0),
  stderr: text,
});

/** The rig's in-memory simulators (AGENTOS_FAKE_SIM) */
/** The rig's device types when its description names none */
const FAKE_TYPES = ["iPhone Air", "iPhone Duo", "iPhone 17", "iPad Air"];

export function fakeSimctl(fake: FakeSim, bootMs = 300): Simctl {
  const devices = fake.devices;
  /** Links opened, by device, for the tests */
  const opened = new Map<string, string[]>();
  const find = (udid: string) => devices.find((d) => d.udid === udid);
  /** lastBootedAt: booted when the fake was made, or by its own boot */
  const bootedAt = new Map<string, number>();
  /** Installed apps by device */
  const installed = new Map<string, Set<string>>();
  /**
   * Each installed app's folder, by device and bundle id, and what its
   * Info.plist said: simctl copies the app into the device, so the folder
   * it was installed from may go
   */
  const folders = new Map<string, string>();
  const infos = new Map<string, Record<string, unknown>>();
  for (const d of devices)
    if (d.state === "Booted") bootedAt.set(d.udid, Date.now());
  return {
    async list() {
      return devices.map((d) => ({
        udid: d.udid,
        name: d.name,
        runtime: d.runtime,
        state: deviceState(d.state),
        used: d.used !== false || d.state !== "Shutdown",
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
    async install(udid, appPath) {
      const d = find(checked(udid));
      if (!d || d.state !== "Booted")
        return fail("Unable to install: device is not booted");
      const info = await this.readAppInfo(checkedApp(appPath));
      const id = info?.CFBundleIdentifier;
      if (typeof id !== "string")
        return fail("Missing bundle ID in the app's Info.plist");
      const set = installed.get(d.udid) ?? new Set<string>();
      set.add(id);
      installed.set(d.udid, set);
      const kept = `/fake-sim/${d.udid}/${id}.app`;
      folders.set(`${d.udid} ${id}`, kept);
      infos.set(kept, info!);
      console.log(`[sim] fake install ${id} on ${d.name}`);
      return ok();
    },
    async launch(udid, bundleId) {
      const d = find(checked(udid));
      if (!d || d.state !== "Booted") return fail("Device not booted");
      if (!installed.get(d.udid)?.has(checkedBundle(bundleId)))
        return fail("The application could not be found");
      // The rig reads what was opened in the server's log
      console.log(`[sim] fake launch ${bundleId} on ${d.name}`);
      return ok();
    },
    async appInstalled(udid, bundleId) {
      return (
        installed.get(checked(udid))?.has(checkedBundle(bundleId)) ?? false
      );
    },
    async appContainer(udid, bundleId) {
      const id = checkedBundle(bundleId);
      if (!installed.get(checked(udid))?.has(id)) return null;
      return folders.get(`${udid} ${id}`) ?? null;
    },
    async runtimes() {
      const labels = [
        ...new Set([
          ...devices.map((d) => d.runtime),
          ...(fake.runtimes ?? []),
        ]),
      ].filter((l) => /^iOS \d{1,3}\.\d{1,3}$/.test(l));
      const types = fake.deviceTypes ?? FAKE_TYPES;
      return parseRuntimes({
        runtimes: labels.map((l) => ({
          identifier: `com.apple.CoreSimulator.SimRuntime.${l.replace(/^iOS /, "iOS-").replace(".", "-")}`,
          isAvailable: true,
          supportedDeviceTypes: types.map((name) => ({
            identifier: `com.apple.CoreSimulator.SimDeviceType.${name.replace(/[^A-Za-z0-9]+/g, "-")}`,
            name,
          })),
        })),
      });
    },
    async create(name, typeId, runtimeId) {
      if (!madeName(name) || !DEVICE_TYPE_ID.test(typeId))
        return fail("Invalid device type");
      const label = runtimeLabel(runtimeId);
      if (!label) return fail("Invalid runtime");
      const types = fake.deviceTypes ?? FAKE_TYPES;
      const type = types.find(
        (t) =>
          `com.apple.CoreSimulator.SimDeviceType.${t.replace(/[^A-Za-z0-9]+/g, "-")}` ===
          typeId
      );
      if (!type) return fail("Invalid device type");
      const hex = (n: number) =>
        Array.from({ length: n }, () =>
          "0123456789ABCDEF".charAt(Math.floor(Math.random() * 16))
        ).join("");
      const udid = `${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}`;
      devices.push({
        udid,
        name,
        runtime: label,
        state: "Shutdown",
        used: false,
        type,
      });
      return { code: 0, stdout: Buffer.from(`${udid}\n`), stderr: "" };
    },
    async remove(udid) {
      const at = devices.findIndex((d) => d.udid === checked(udid));
      if (at < 0) return fail("Invalid device");
      if (devices[at].state !== "Shutdown")
        return fail("Unable to delete a device in the current state: Booted");
      devices.splice(at, 1);
      installed.delete(udid);
      return ok();
    },
    async openUrl(udid, url) {
      const d = find(checked(udid));
      if (!d || d.state !== "Booted") return fail("Device not booted");
      const list = opened.get(d.udid) ?? [];
      list.push(checkedUrl(url));
      opened.set(d.udid, list);
      console.log(`[sim] fake openurl on ${d.name}`);
      return ok();
    },
    async readAppInfo(appPath) {
      const copy = infos.get(appPath);
      if (copy) return copy;
      // The rig's "Info.plist" is JSON: an app a command run made on Linux
      try {
        const f = path.join(checkedApp(appPath), "Info.plist");
        const st = fs.lstatSync(f);
        if (!st.isFile() || st.size > APP_INFO_MAX) return null;
        const v = JSON.parse(fs.readFileSync(f, "utf8"));
        return v && typeof v === "object" && !Array.isArray(v) ? v : null;
      } catch {
        return null;
      }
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
