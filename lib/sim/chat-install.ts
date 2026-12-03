/**
 * A chat installs an app on a simulator here. Installing is running code
 * on this Mac's simulator, so it needs the commands switch for this Mac too
 * (the hub's word, hubCommands, with hubAgents), and the app is never a
 * path a chat names: it is a .app folder that a command run THIS SAME CHAT
 * started HERE kept (lib/commands/kept-store.ts). The hub sends only which
 * kept item it checked ({run, n, sha256, path}); this Mac checks its own
 * job row (the same chat started it), its own manifest and the file's hash,
 * unpacks it into a fresh 0700 folder with the system tar (an argument
 * list, no shell), checks every part of the path, reads the bundle id and
 * installs with `xcrun simctl install`. The folder is always removed.
 *
 * What this can't stop: a chat that claims another chat's name (the actor
 * header, as run_command trusts it). It gains nothing: installing needs
 * commands allowed here, which already let any chat run any command.
 * Server only.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { cleanName } from "./chat-rules";
import {
  isBundleId,
  type ChatRefusalParams,
  type ChatCode,
  type ChatWho,
} from "./chat-types";
import type { Simctl } from "./simctl";
import type { UsageLine } from "./usage";

/** At least this much room is left when the app is unpacked */
export const INSTALL_MIN_FREE = 2 * 1024 * 1024 * 1024;
const TAR_MS = 120_000;
const TARS = ["/usr/bin/tar", "/bin/tar"];

export interface InstallItem {
  run: string;
  n: number;
  sha256: string;
  path: string;
}

interface ManifestLike {
  expiresAt: number;
  items: {
    n?: number;
    path: string;
    kind?: "file" | "folder";
    size?: number;
    sha256?: string;
  }[];
}

export interface InstallDeps {
  /** Commands are allowed here for the hub's chats (hubCommands && hubAgents) */
  commandsAllowed(): boolean;
  /** This Mac's own row of the run (role 'run') */
  runRow(id: string): { kind: string; origin_session: string | null } | null;
  manifest(id: string): Promise<ManifestLike | null>;
  keptDir(id: string): string;
  keptRoot(): string;
  simctl(): Simctl;
  simHome(): string;
  freeBytes(): Promise<number>;
  minFree: number;
  macName(): string;
  usage(line: UsageLine): void;
  now(): number;
  /**
   * Asked again just before simctl install: the owner may have taken the
   * screen while the app was unpacked (lib/sim/session.ts chatApp)
   */
  beforeInstall?(): { code: ChatCode; params?: ChatRefusalParams } | null;
}

export type InstallOutcome =
  | { ok: true; app: { bundleId: string; name: string } }
  | { code: ChatCode; params?: ChatRefusalParams };

function inside(parent: string, child: string): boolean {
  const p = parent.endsWith(path.sep) ? parent : parent + path.sep;
  return child.startsWith(p) && child !== parent;
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  const handle = await fsp.open(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW
  );
  try {
    for await (const chunk of handle.createReadStream())
      hash.update(chunk as Buffer);
  } finally {
    await handle.close().catch(() => {});
  }
  return hash.digest("hex");
}

function tarBin(): string | null {
  for (const t of TARS) {
    try {
      if (fs.statSync(t).isFile()) return t;
    } catch {
      // next
    }
  }
  return null;
}

function untar(bin: string, into: string): Promise<boolean> {
  const tar = tarBin();
  if (!tar) return Promise.resolve(false);
  const env: Record<string, string> = { PATH: "/usr/bin:/bin" };
  for (const k of ["HOME", "LANG"]) {
    const v = process.env[k];
    if (v) env[k] = v;
  }
  return new Promise((resolve) => {
    execFile(
      tar,
      ["-x", "-z", "-f", bin, "-C", into, "--no-same-owner"],
      {
        env: env as NodeJS.ProcessEnv,
        timeout: TAR_MS,
        maxBuffer: 64 * 1024,
        shell: false,
      },
      (err) => resolve(!err)
    );
  });
}

/** Every part from the folder down to the app is a real folder, inside it */
async function realAppIn(tmp: string, rel: string): Promise<string | null> {
  const parts = rel.split("/");
  let cur = tmp;
  for (const part of parts) {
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
    const realTmp = await fsp.realpath(tmp);
    const real = await fsp.realpath(cur);
    return inside(realTmp, real) ? real : null;
  } catch {
    return null;
  }
}

const lastLine = (s: string) =>
  cleanName(
    s
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .pop() ?? "",
    300
  );

/**
 * Installs the kept app on a booted device. Checked in order; the caller
 * has checked the switches, the device and the installs limit
 */
export async function installKept(
  chat: ChatWho & { hub: string },
  item: InstallItem,
  device: { udid: string; name: string },
  deps: InstallDeps
): Promise<InstallOutcome> {
  const noRun = { code: "no_run" as const };
  if (!deps.commandsAllowed()) return { code: "commands_off" };
  const row = deps.runRow(item.run);
  if (!row || row.kind !== "command" || row.origin_session !== chat.session)
    return noRun;
  const m = await deps.manifest(item.run);
  if (!m) return { code: "kept_gone" };
  if (m.expiresAt <= deps.now()) return { code: "kept_gone" };
  const kept = m.items.find(
    (i) =>
      i.n === item.n &&
      i.kind === "folder" &&
      i.path === item.path &&
      i.sha256 === item.sha256
  );
  if (!kept) return noRun;

  // The packed folder: a plain file of its own, inside the kept root
  let bin: string;
  try {
    bin = path.join(deps.keptDir(item.run), `${item.n}.bin`);
    const st = await fsp.lstat(bin);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) return noRun;
    const root = await fsp.realpath(deps.keptRoot());
    if (!inside(root, await fsp.realpath(bin))) return noRun;
    if ((await sha256Of(bin)) !== item.sha256) return noRun;
    const room = await deps.freeBytes();
    if (room < Math.max(deps.minFree, 2 * st.size))
      return {
        code: "install_failed",
        params: { details: `Not enough free space on ${deps.macName()}.` },
      };
  } catch {
    return noRun;
  }

  const base = path.join(deps.simHome(), "tmp");
  const tmp = path.join(base, `install-${randomBytes(8).toString("hex")}`);
  try {
    await fsp.mkdir(base, { recursive: true, mode: 0o700 });
    await fsp.mkdir(tmp, { mode: 0o700 });
    if (!(await untar(bin, tmp)))
      return {
        code: "install_failed",
        params: { details: "The kept app couldn't be unpacked." },
      };
    const app = await realAppIn(tmp, item.path);
    if (!app) return noRun;
    const info = await deps.simctl().readAppInfo(app);
    const bundleId = info?.CFBundleIdentifier;
    if (!isBundleId(bundleId))
      return {
        code: "install_failed",
        params: { details: "That app has no usable bundle id." },
      };
    const name =
      cleanName(info?.CFBundleDisplayName) ||
      cleanName(info?.CFBundleName) ||
      cleanName(path.basename(item.path).replace(/\.app$/, "")) ||
      bundleId;
    // Asked again after the unpacking: commands may have been turned off
    if (!deps.commandsAllowed()) return { code: "commands_off" };
    const held = deps.beforeInstall?.() ?? null;
    if (held) return held;
    const r = await deps.simctl().install(device.udid, app);
    if (r.code !== 0)
      return {
        code: "install_failed",
        params: {
          device: device.name,
          ...(lastLine(r.stderr) ? { details: lastLine(r.stderr) } : {}),
        },
      };
    deps.usage({
      at: deps.now(),
      device: device.udid,
      name: device.name,
      who: "chat",
      client: null,
      via: "link",
      kind: "install",
      n: 1,
      chat: { session: chat.session, title: chat.title, hub: chat.hub },
      run: item.run,
      app: name,
      bundle: bundleId,
    });
    return { ok: true, app: { bundleId, name } };
  } catch {
    return {
      code: "install_failed",
      params: { device: device.name },
    };
  } finally {
    await removeAll(tmp);
  }
}

/** rm -rf, even of folders the archive made unwritable */
async function removeAll(dir: string): Promise<void> {
  try {
    await fsp.rm(dir, { recursive: true, force: true });
    return;
  } catch {
    // below
  }
  const open = async (d: string): Promise<void> => {
    try {
      const st = await fsp.lstat(d);
      if (!st.isDirectory() || st.isSymbolicLink()) return;
      await fsp.chmod(d, 0o700);
      for (const e of await fsp.readdir(d)) await open(path.join(d, e));
    } catch {
      // gone or not ours
    }
  };
  await open(dir);
  await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
}
