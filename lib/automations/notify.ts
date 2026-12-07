/**
 * Labs' Automations, telling the owner: which runs notify under each
 * automation's choice, what the push says (its name and the first lines of
 * its summary), and the line a run's prompt gets so "nothing to report" can
 * be told apart. Pure and client-safe: the runner, the page and the tests
 * share it.
 */

import { NOTHING_MARKER, type NotifyChoice } from "./types";

/** How a run came out, for its notice */
export type RunOutcome = "done" | "failed" | "skipped" | "paused";

/** Lines of the summary a push carries, and its length at most */
export const PUSH_LINES = 3;
export const PUSH_BODY_MAX = 240;

/** The words a run's chat is asked to answer with when there's nothing */
export function markerAsk(): string {
  return `If there is nothing worth telling me, reply with exactly "${NOTHING_MARKER}" and nothing else.`;
}

/**
 * What each run's chat is sent: the prompt as written, plus the marker ask
 * when the owner only wants to hear when there's something to say
 */
export function promptToSend(prompt: string, notify: NotifyChoice): string {
  return notify === "something" ? `${prompt}\n\n${markerAsk()}` : prompt;
}

/**
 * A summary that says nothing: empty, or the marker alone (any case, with
 * quotes, full stop or markdown around it)
 */
export function nothingToSay(summary: string | null | undefined): boolean {
  if (!summary) return true;
  const flat = summary
    .replace(/[`*_"'“”‘’.!>#\s-]+/g, " ")
    .trim()
    .toLowerCase();
  return flat === "" || flat === NOTHING_MARKER.toLowerCase();
}

/** Whether a run that came out this way tells the owner, by its choice */
export function shouldTell(
  choice: NotifyChoice,
  outcome: RunOutcome,
  summary: string | null
): boolean {
  if (choice === "never") return false;
  const bad = outcome !== "done";
  switch (choice) {
    case "failed":
      return bad;
    case "finished":
      return true;
    case "something":
      return bad || !nothingToSay(summary);
  }
}

/** The first lines of a summary, flattened for a notification */
export function summaryLines(
  summary: string,
  lines = PUSH_LINES,
  max = PUSH_BODY_MAX
): string {
  const kept = summary
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, lines)
    .join("\n");
  return kept.length > max ? `${kept.slice(0, max - 1).trimEnd()}…` : kept;
}

const TITLES: Record<RunOutcome, string> = {
  done: "Automation finished",
  failed: "Automation failed",
  skipped: "Automation skipped",
  paused: "Automation paused",
};

/**
 * The notice for a run: the automation's name in the title, and the first
 * lines of its summary (a finished run) or what went wrong. Title only: no
 * summary text at all, only that it finished
 */
export function automationNotice(
  name: string,
  outcome: RunOutcome,
  text: string | null,
  opts: { titleOnly: boolean; tried: boolean }
): { title: string; body: string } {
  const title = `${TITLES[outcome]}: ${name}${opts.tried ? " (tried by you)" : ""}`;
  if (outcome === "done") {
    if (opts.titleOnly) return { title, body: "Open AgentOS to read it" };
    if (!text || nothingToSay(text))
      return { title, body: nothingToSay(text) ? NOTHING_MARKER : "Finished" };
    return { title, body: summaryLines(text) };
  }
  return { title, body: text ? summaryLines(text, 2) : TITLES[outcome] };
}

/**
 * Whether a notice may go out as a push at all, by the app's own switches:
 * a channel on, the chat not on screen, and a finish (not a failure) only
 * while "Chat finished" is on. History keeps it either way
 */
export function pushAllowed(
  outcome: RunOutcome,
  switches: { channels: boolean; finished: boolean; watching: boolean }
): boolean {
  if (!switches.channels || switches.watching) return false;
  if (outcome === "done") return switches.finished;
  return true;
}
