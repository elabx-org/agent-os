/**
 * owner/name from a git remote URL, for github.com only. The URL and any
 * credentials in it are never kept: only the slug comes back. Pure.
 */

import { isRepoSlug } from "./types";

/** owner/name from a github.com remote URL; null for anything else */
export function parseGithubSlug(remote: unknown): string | null {
  if (typeof remote !== "string") return null;
  const url = remote.trim();
  if (!url || url.length > 2000 || /[\s?#\\]/.test(url)) return null;
  let rest: string | null = null;
  const scp = /^git@github\.com:(.+)$/i.exec(url);
  if (scp) {
    rest = scp[1];
  } else {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") return null;
    if (parsed.protocol === "ssh:") {
      if (parsed.username !== "git" || (parsed.port && parsed.port !== "22"))
        return null;
    } else if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    } else if (parsed.port && parsed.port !== "443" && parsed.port !== "80") {
      return null;
    }
    rest = parsed.pathname.replace(/^\//, "");
  }
  rest = rest.replace(/\/$/, "").replace(/\.git$/i, "");
  return isRepoSlug(rest) ? rest : null;
}

/**
 * A branch name AgentOS passes on: 1 to 255 characters, starts with a
 * letter or digit (never "-"), only letters, digits and . _ / + -, and none
 * of git's forbidden pieces. Pure.
 */
export function isBranchName(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > 255)
    return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/+-]*$/.test(value)) return false;
  if (
    value.includes("..") ||
    value.includes("//") ||
    value.includes("@{") ||
    value.includes(".lock/")
  )
    return false;
  return !/(?:\/|\.|\.lock)$/.test(value);
}
