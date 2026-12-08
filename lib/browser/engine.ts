/**
 * Which Chrome the chat browser starts on this server: the path the owner
 * set in Settings, checked (absolute, a regular executable file, a name
 * that looks like Chrome, Chromium or Chrome's headless shell, and its own
 * --version answering), and the places on this server where one may
 * already be (looked at, never run) for the owner to pick from. Server only.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fakeBrowserOn } from "./fake";
import type { EngineView } from "./types";

const execFileAsync = promisify(execFile);

/** chrome, chromium, google-chrome(-stable), chromium-browser, headless_shell, macOS's apps... */
export const ENGINE_NAME_RE =
  /^(chrome|chromium|chromium-browser|google-chrome(-stable|-beta|-unstable)?|chrome-headless-shell|headless_shell|Google Chrome|Chromium|Microsoft Edge)$/;

/** Pure: a path the owner may set at all */
export function enginePathShape(p: unknown): string | null {
  if (typeof p !== "string") return null;
  const clean = p.trim();
  if (!clean.startsWith("/") || clean.length > 1024) return null;
  if (/[\u0000-\u001f]/.test(clean)) return null;
  if (path.normalize(clean) !== clean) return null;
  if (!ENGINE_NAME_RE.test(path.basename(clean))) return null;
  return clean;
}

/** A regular file this server's user may run */
export function runnable(p: string): boolean {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The path checked, and what its --version says */
export async function checkEngine(p: unknown): Promise<EngineView> {
  const shape = enginePathShape(p);
  if (!shape)
    return {
      state: "bad",
      path: typeof p === "string" ? p.slice(0, 1024) : null,
      version: null,
      text: "Give the full path to Chrome or Chromium, like /usr/bin/chromium.",
    };
  if (!runnable(shape))
    return {
      state: "bad",
      path: shape,
      version: null,
      text: "Nothing this server can run is at that path.",
    };
  try {
    const { stdout } = await execFileAsync(shape, ["--version"], {
      timeout: 10_000,
      maxBuffer: 64 * 1024,
      env: {
        NODE_ENV: process.env.NODE_ENV,
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: os.tmpdir(),
      },
    });
    const version = stdout.toString().trim().split("\n")[0].slice(0, 80);
    if (!/chrom|microsoft edge/i.test(version))
      return {
        state: "bad",
        path: shape,
        version: null,
        text: "That program doesn't say it is Chrome or Chromium.",
      };
    return { state: "ready", path: shape, version, text: null };
  } catch {
    return {
      state: "bad",
      path: shape,
      version: null,
      text: "It didn't answer when asked its version.",
    };
  }
}

/** Where macOS keeps Chrome, Edge and Chromium in an Applications folder */
export function macApps(dir: string): string[] {
  return [
    "Google Chrome.app/Contents/MacOS/Google Chrome",
    "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "Chromium.app/Contents/MacOS/Chromium",
  ].map((p) => path.join(dir, p));
}

/** Places a Chrome may be on this server, newest Playwright build first */
export function engineCandidates(): string[] {
  const out = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/opt/google/chrome/chrome",
    ...macApps("/Applications"),
    ...macApps(path.join(os.homedir(), "Applications")),
  ].filter(runnable);
  const cache = path.join(os.homedir(), ".cache", "ms-playwright");
  try {
    const builds = fs
      .readdirSync(cache)
      .filter((d) => /^chromium(_headless_shell)?-\d+$/.test(d))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const d of builds)
      for (const sub of [
        "chrome-linux64/chrome",
        "chrome-linux/chrome",
        "chrome-headless-shell-linux64/chrome-headless-shell",
      ]) {
        const p = path.join(cache, d, sub);
        if (runnable(p)) out.push(p);
      }
  } catch {}
  return [...new Set(out)].slice(0, 8);
}

/** The engine's state: checked again only when the path changed */
const shared = globalThis as typeof globalThis & {
  __agentosBrowserEngine?: EngineView;
};

export async function engineFor(
  p: string | null,
  fresh = false
): Promise<EngineView> {
  if (fakeBrowserOn())
    return {
      state: "fake",
      path: null,
      version: "Fake browser (test rig)",
      text: null,
    };
  if (!p) return { state: "none", path: null, version: null, text: null };
  const was = shared.__agentosBrowserEngine;
  if (!fresh && was && was.path === p) return was;
  const now = await checkEngine(p);
  shared.__agentosBrowserEngine = now;
  return now;
}

// ---------- on a linked machine ----------

/**
 * A linked machine can run its chats' browser: the rig's fake, or a
 * Chrome, Edge or Chromium already installed where engineCandidates looks
 * (looked at, never run, never downloaded). Its hello names browser1 only
 * then (lib/link/machine.ts)
 */
export function browserHere(): boolean {
  if (fakeBrowserOn()) return true;
  try {
    return engineCandidates().length > 0;
  } catch {
    return false;
  }
}

const NONE_AGAIN_MS = 60_000;
const machineShared = globalThis as typeof globalThis & {
  __agentosMachineEngine?: { at: number; view: EngineView };
};

/**
 * The browser a linked machine's chats use: the first installed one that
 * answers its --version as Chrome, Edge or Chromium. Nobody sets a path on
 * a machine; a found one is kept, none is looked for again after a minute
 */
export async function machineEngine(
  now = Date.now(),
  candidates: () => string[] = engineCandidates
): Promise<EngineView> {
  if (fakeBrowserOn())
    return {
      state: "fake",
      path: null,
      version: "Fake browser (test rig)",
      text: null,
    };
  const was = machineShared.__agentosMachineEngine;
  if (
    was &&
    (was.view.state === "ready" ? runnable(was.view.path ?? "") : true) &&
    (was.view.state === "ready" || now - was.at < NONE_AGAIN_MS)
  )
    return was.view;
  let view: EngineView = {
    state: "none",
    path: null,
    version: null,
    text: "No Chrome, Edge or Chromium is installed on this machine.",
  };
  for (const p of candidates()) {
    const checked = await checkEngine(p);
    if (checked.state === "ready") {
      view = checked;
      break;
    }
  }
  machineShared.__agentosMachineEngine = { at: now, view };
  return view;
}

/** The path machineEngine found last, for the manager's settings (sync) */
export function machineEnginePath(): string | null {
  const v = machineShared.__agentosMachineEngine?.view;
  return v?.state === "ready" ? v.path : null;
}
