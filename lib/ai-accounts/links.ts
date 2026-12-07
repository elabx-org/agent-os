/**
 * An account's config folder and its links into the default's
 * (Labs' "Several AI accounts"). What is shared is linked, never copied:
 * settings, CLAUDE.md, skills, commands, agents, plugins and projects/
 * (transcripts and auto-memory, which is what lets a chat carry on under
 * another account), and file-history and todos when they exist. What is
 * the account's own is never linked or copied: its sign-in, .claude.json,
 * sessions/, the background agents' state, history.jsonl, statsig.
 *
 * A link is made only where nothing is: a real file or folder already in
 * the account's folder is left alone and reported. Removing an account
 * renames its folder aside; nothing is followed or deleted. Server only.
 */

import fs from "fs";
import path from "path";
import { agentOsHome } from "../push/config";
import { ACCOUNT_ID } from "./types";

/** Linked from the default's config into each account's */
export const SHARED_ENTRIES = [
  "settings.json",
  "CLAUDE.md",
  "skills",
  "commands",
  "agents",
  "plugins",
  "projects",
  "file-history",
  "todos",
] as const;

/**
 * Made in the default's config when missing, so the link exists from the
 * start: an account that wrote its own projects/ first could never share
 * its conversations without a merge
 */
const MADE_IF_MISSING = new Set<string>(["projects"]);

/** Never linked, never copied: each account's own (documentation and tests) */
export const SEPARATE_ENTRIES = [
  ".credentials.json",
  ".claude.json",
  "sessions",
  "history.jsonl",
  "statsig",
  "shell-snapshots",
  "ide",
] as const;

/** The login file whose existence says an account is signed in */
export const LOGIN_FILE = ".credentials.json";

/** Where account folders live: beside AgentOS's own home, never inside it */
export function accountsRoot(): string {
  return path.join(
    path.dirname(path.resolve(agentOsHome())),
    ".claude-accounts"
  );
}

/** An account's folder, from its id (checked by the caller) */
export function accountDirFor(id: string, root = accountsRoot()): string {
  return path.join(root, id);
}

export interface LinkReport {
  /** Links made now */
  linked: string[];
  /** Links already right */
  ok: string[];
  /** A real file or folder sits where the link goes: left alone */
  blocked: string[];
  /** Nothing to link to in the default's config (yet) */
  missing: string[];
}

function lstat(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

/**
 * Makes (or re-checks) the account folder's links into `defaultDir`.
 * Idempotent: run before every launch under the account. A link that
 * points elsewhere is replaced (it is only a link); anything real is never
 * touched. Throws when the account folder itself is a link or not a folder.
 */
export function linkAccount(
  defaultDir: string,
  accountDir: string
): LinkReport {
  const report: LinkReport = { linked: [], ok: [], blocked: [], missing: [] };
  const own = lstat(accountDir);
  if (!own) {
    fs.mkdirSync(accountDir, { recursive: true, mode: 0o700 });
  } else if (own.isSymbolicLink() || !own.isDirectory()) {
    throw new Error("The account's folder isn't a plain folder");
  }
  fs.chmodSync(accountDir, 0o700);
  const from = path.resolve(defaultDir);
  if (fs.realpathSync(accountDir) === safeRealpath(from)) {
    throw new Error("An account can't link to itself");
  }
  for (const name of SHARED_ENTRIES) {
    const target = path.join(from, name);
    const link = path.join(accountDir, name);
    if (!fs.existsSync(target)) {
      if (MADE_IF_MISSING.has(name)) {
        fs.mkdirSync(target, { recursive: true, mode: 0o700 });
      } else {
        report.missing.push(name);
        continue;
      }
    }
    const here = lstat(link);
    if (!here) {
      fs.symlinkSync(target, link);
      report.linked.push(name);
      continue;
    }
    if (!here.isSymbolicLink()) {
      report.blocked.push(name);
      continue;
    }
    if (fs.readlinkSync(link) === target) {
      report.ok.push(name);
      continue;
    }
    // Ours, pointing elsewhere (the default's folder moved): a link only
    fs.unlinkSync(link);
    fs.symlinkSync(target, link);
    report.linked.push(name);
  }
  return report;
}

function safeRealpath(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

/**
 * Moves an account's folder aside as `<id>.removed-<ms>` in the same
 * place: a rename, so nothing inside is followed or deleted and the shared
 * targets stay as they are. Refuses a folder outside `root`, a link, or
 * anything but a plain folder. Returns where it went, or null when there
 * was no folder.
 */
export function moveAccountDirAside(
  dir: string,
  root = accountsRoot(),
  now = Date.now()
): string | null {
  const resolved = path.resolve(dir);
  if (path.dirname(resolved) !== path.resolve(root)) {
    throw new Error("That folder isn't an account folder");
  }
  const st = lstat(resolved);
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error("The account's folder isn't a plain folder");
  }
  const aside = `${resolved}.removed-${now}`;
  fs.renameSync(resolved, aside);
  return aside;
}

/**
 * Signed in, by the login file's existence only (never read). On macOS
 * Claude keeps the login in the Keychain: "unknown"
 */
export function signedInState(
  dir: string,
  platform: NodeJS.Platform = process.platform
): "yes" | "no" | "unknown" {
  if (platform === "darwin") return "unknown";
  return fs.existsSync(path.join(dir, LOGIN_FILE)) ? "yes" : "no";
}

/**
 * The account folders on disk (a plain folder with an account's id for a
 * name; one moved aside isn't): where a running Claude on another account
 * records itself. Read without the database, for the readers that only
 * know a pane
 */
export function accountDirsOnDisk(root = accountsRoot()): string[] {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && ACCOUNT_ID.test(e.name))
      .map((e) => path.join(root, e.name));
  } catch {
    return [];
  }
}
