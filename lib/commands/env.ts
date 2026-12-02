/**
 * What a command run gets of its environment: built here, on the machine
 * that runs it, from that machine's own AgentOS process, never from the
 * request. An allow-list: AgentOS's own settings, its secrets, link keys,
 * tokens and the session's variables stay out. The login shell then adds
 * what the user's own profile adds, as their terminal would. Server only.
 */

import fs from "fs";
import path from "path";

/** Taken from AgentOS's own environment when set */
const KEEP = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TZ",
] as const;

const FLOOR = ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const DARWIN_FLOOR = ["/opt/homebrew/bin", "/opt/homebrew/sbin"];

/** PATH with only absolute folders, and the usual ones added at the end */
export function commandPath(
  value: string | undefined,
  platform: NodeJS.Platform = process.platform
): string {
  const dirs: string[] = [];
  for (const dir of (value ?? "").split(":")) {
    // An empty or relative entry would look in the command's own folder
    if (dir && path.isAbsolute(dir) && !dirs.includes(dir)) dirs.push(dir);
  }
  for (const dir of platform === "darwin"
    ? [...FLOOR, ...DARWIN_FLOOR]
    : FLOOR) {
    if (!dirs.includes(dir)) dirs.push(dir);
  }
  return dirs.join(":");
}

/** The environment a command starts with */
export function commandEnv(
  cache: string,
  from: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of KEEP) {
    const value = from[name];
    if (typeof value === "string" && value && !value.includes("\0")) {
      env[name] = value;
    }
  }
  env.PATH = commandPath(from.PATH, platform);
  // No colours or prompts a log can't show, and no watch modes
  env.TERM = "dumb";
  env.CI = "1";
  // Build output worth keeping between runs (-derivedDataPath $AGENTOS_CACHE/…)
  env.AGENTOS_CACHE = cache;
  return env;
}

/** The login shell a command runs in: the user's bash or zsh, else the usual one */
export function shellFor(
  from: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  shells = "/etc/shells"
): { shell: string; args: string[] } {
  const args = ["-l", "-c"];
  const wanted = from.SHELL;
  if (
    wanted &&
    path.isAbsolute(wanted) &&
    ["bash", "zsh"].includes(path.basename(wanted))
  ) {
    try {
      const listed = fs
        .readFileSync(shells, "utf8")
        .split("\n")
        .map((l) => l.trim());
      if (listed.includes(wanted) && fs.existsSync(wanted)) {
        return { shell: wanted, args };
      }
    } catch {
      // No list of shells: the usual one
    }
  }
  const usual = platform === "darwin" ? "/bin/zsh" : "/bin/bash";
  if (fs.existsSync(usual)) return { shell: usual, args };
  return { shell: "/bin/sh", args };
}
