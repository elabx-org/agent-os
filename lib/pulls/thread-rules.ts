/**
 * The rules for a reply, resolve or reopen on a review thread, before
 * anything is sent, and the plain lines the page shows after. The thread
 * must still be on the pull request, on the same file, and in the state
 * the page showed. Pure: the server passes in what it read and the time.
 */

import {
  REPLY_MAX,
  type PullThread,
  type ThreadAction,
  type ThreadRefusal,
  type WriteProblem,
} from "./types";

// Control characters other than tab and new line, zero-width characters
// and direction marks: what the owner approves must read as what is posted
const HIDDEN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

/** Why a reply can't be posted as it is; null when it can. Pure */
export function replyProblem(
  text: unknown
): "empty" | "too_long" | "hidden_chars" | null {
  if (typeof text !== "string" || !text.trim()) return "empty";
  if (Array.from(text).length > REPLY_MAX) return "too_long";
  if (HIDDEN.test(text)) return "hidden_chars";
  return null;
}

/** At most this many thread writes in THREAD_WINDOW_MS */
export const THREAD_WRITES_MAX = 30;
export const THREAD_WINDOW_MS = 10 * 60_000;

/** busy while any write runs; too_many past 30 in 10 minutes; else null */
export function threadGate(
  state: { writing: boolean; threadTimes: readonly number[] },
  now: number
): "busy" | "too_many" | null {
  if (state.writing) return "busy";
  const recent = state.threadTimes.filter((t) => now - t < THREAD_WINDOW_MS);
  return recent.length >= THREAD_WRITES_MAX ? "too_many" : null;
}

/**
 * Why the fresh read no longer agrees with what the page showed, or null
 * when the write may go
 */
export function threadMismatch(
  threads: readonly Pick<PullThread, "id" | "path" | "resolved">[],
  body: { thread: string; path: string; action: ThreadAction }
): ThreadRefusal | null {
  const t = threads.find((x) => x.id === body.thread);
  if (!t) return "unknown_thread";
  if (t.path !== body.path) return "path_changed";
  if (body.action === "resolve" && t.resolved) return "already_resolved";
  if (body.action === "unresolve" && !t.resolved) return "not_resolved";
  return null;
}

const REFUSED: Record<ThreadRefusal, string> = {
  unknown_thread:
    "That thread isn't on this pull request any more, so nothing was sent.",
  path_changed:
    "That thread is on a different file now, so nothing was sent. Read the threads again.",
  already_resolved: "That thread is already resolved.",
  not_resolved: "That thread is already open.",
  read_failed:
    "AgentOS couldn't read the threads again first, so nothing was sent.",
  busy: "Another change to GitHub is going. Try again in a moment.",
  too_many:
    "Too many thread changes in the last 10 minutes. Wait a little and try again.",
  empty: "Write a reply first.",
  too_long: "The reply is longer than 4000 characters.",
  hidden_chars:
    "The reply has hidden characters (control or direction marks). Take them out and try again.",
};

export const threadRefusedLine = (reason: ThreadRefusal): string =>
  REFUSED[reason];

/** GitHub didn't take it: in plain words, never gh's own */
export function threadFailedLine(problem: WriteProblem): string {
  switch (problem) {
    case "signed_out":
      return "GitHub isn't signed in on this server, so nothing was sent.";
    case "gh_missing":
      return "The GitHub program isn't installed on this server, so nothing was sent.";
    case "rate_limited":
      return "GitHub is limiting requests right now. Try again in a few minutes.";
    case "no_permission":
      return "This server's GitHub sign-in can't change threads in this repository.";
    case "timeout":
      return "GitHub didn't answer in time. Read the threads again to see if it went through.";
    default:
      return "GitHub didn't take it. Read the threads again and try once more.";
  }
}

export function threadDoneLine(action: ThreadAction): string {
  if (action === "reply") return "Your reply is on GitHub.";
  if (action === "resolve") return "The thread is resolved on GitHub.";
  return "The thread is open again on GitHub.";
}
