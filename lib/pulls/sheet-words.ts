/**
 * Approve and merge (Pull requests, second slice): every word the page
 * says around the two writes that the server doesn't send itself. The
 * server's own lines (stopLine, writeLine, doneLine in words.ts) are shown
 * as they come. Pure and client-safe, so tests import it as is.
 */

import type { MergeMethod, PullSheet, WriteAction, WriteRecord } from "./types";
import { MERGE_METHODS } from "./types";
import { listWords, stackedLine, type MergeWaitWords } from "./words";

const plural = (n: number, one: string, many: string) =>
  n === 1 ? `1 ${one}` : `${n} ${many}`;

export const sha7 = (sha: string) => sha.slice(0, 7);

/** "Squash", "Merge commit", "Rebase" */
export function methodName(method: MergeMethod): string {
  switch (method) {
    case "squash":
      return "Squash";
    case "merge":
      return "Merge commit";
    case "rebase":
      return "Rebase";
  }
}

/** "just now", "1 minute ago", "3 hours ago", then "yesterday" and "N days ago" */
export function agoWords(at: number, now: number): string {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 60) return "just now";
  const min = Math.floor(s / 60);
  if (min < 60) return min === 1 ? "1 minute ago" : `${min} minutes ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return h === 1 ? "1 hour ago" : `${h} hours ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/** "You approved this from AgentOS 2 minutes ago." */
export function recordLine(r: WriteRecord, now: number): string {
  const verb = r.action === "approve" ? "approved" : "merged";
  return `You ${verb} this from AgentOS ${agoWords(r.at, now)}.`;
}

/** Who GitHub sees doing it */
export function actsAsLine(viewer: string | null, hubName: string): string {
  return viewer
    ? `${viewer}, via GitHub on ${hubName}`
    : `This server's GitHub sign-in, via GitHub on ${hubName}`;
}

// The "When you merge" block beside one pull request

export const WHEN_YOU_MERGE = "When you merge";
export const METHOD_LATER = "Chosen in the next step";
export const BRANCH_KEPT = "Kept unless you choose to delete it";
export const IS_MERGED = "It is merged.";
export const IS_CLOSED = "It is closed.";
export const DRAFT_BLOCK_LINE =
  "It is a draft, so it can't be approved or merged yet.";
export const OWN_BLOCK_LINE =
  "You opened it, so GitHub doesn't let you approve it.";
export const conflictsBlockLine = (base: string) =>
  `It has conflicts with ${base}. Fix them first, then merge.`;

/** The Method row before the sheet: the last pick here, else later */
export function methodRow(last: MergeMethod | null, base: string): string {
  return last ? `${methodName(last)} into ${base}` : METHOD_LATER;
}

/** What the two buttons can do before any sheet opens */
export interface ActionsState {
  /** No buttons: it is merged or closed */
  gone: string | null;
  approve: boolean;
  merge: boolean;
  /** Merge is offered with GitHub's reasons against it */
  mergeMuted: boolean;
  /** Why a button is off, one line each */
  lines: string[];
}

export function actionsState(input: {
  prState: "open" | "closed" | "merged" | undefined;
  isDraft: boolean;
  mineWhy: "author" | "chat" | null;
  conflicts: boolean;
  blockers: number;
  base: string;
  /** The open pull request it goes into, from the list (lib/pulls/stacks.ts) */
  waits?: MergeWaitWords;
}): ActionsState {
  if (input.prState === "merged")
    return {
      gone: IS_MERGED,
      approve: false,
      merge: false,
      mergeMuted: false,
      lines: [],
    };
  if (input.prState === "closed")
    return {
      gone: IS_CLOSED,
      approve: false,
      merge: false,
      mergeMuted: false,
      lines: [],
    };
  if (input.isDraft)
    return {
      gone: null,
      approve: false,
      merge: false,
      mergeMuted: false,
      lines: [DRAFT_BLOCK_LINE],
    };
  const lines: string[] = [];
  const own = input.mineWhy === "author";
  if (own) lines.push(OWN_BLOCK_LINE);
  const waits = input.waits ?? null;
  if (waits) lines.push(stackedLine(waits));
  else if (input.conflicts) lines.push(conflictsBlockLine(input.base));
  const merge = !input.conflicts && !waits;
  return {
    gone: null,
    approve: !own,
    merge,
    mergeMuted: merge && input.blockers > 0,
    lines,
  };
}

// The confirm sheet

export const READING_SHEET = "Reading the pull request from GitHub…";
export const READ_AGAIN = "Read it again";

export function sheetTitle(
  action: WriteAction,
  n: number,
  base: string | null
): string {
  if (action === "approve") return `Approve #${n}?`;
  return base ? `Merge #${n} into ${base}?` : `Merge #${n}?`;
}

/** After GitHub answered, or the server refused before sending */
export const answeredDescription = (sent: boolean) =>
  sent
    ? "AgentOS sent this to GitHub. Its answer is below."
    : "Nothing was sent to GitHub. The reason is below.";

export const sheetDescription = (action: WriteAction) =>
  action === "approve"
    ? "Check what you are approving. Nothing is sent until you press Approve."
    : "Check what you are merging. Nothing is sent until you press Merge.";

/** Over a sheet that can't send: no button promises anything */
export const STOP_DESCRIPTION = "This is what GitHub says about it now.";

export const runningLabel = (action: WriteAction) =>
  action === "approve" ? "Approving…" : "Merging…";

export function commitsWords(n: number, more: boolean): string {
  if (more) return "100 or more commits";
  return plural(n, "commit", "commits");
}

export const filesWords = (n: number) =>
  plural(n, "file changed", "files changed");

/** "0401bee · 3 commits · 4 files changed" */
export function commitLine(s: PullSheet): string {
  return `${sha7(s.headSha)} · ${commitsWords(s.commits, s.commitsMore)} · ${filesWords(s.changedFiles)}`;
}

export const sourceLine = (src: {
  machine: string;
  project: string;
  alsoOn?: string[];
}) =>
  `${src.machine} says its project ${src.project} uses this repository${
    src.alsoOn?.length
      ? `. ${listWords(src.alsoOn)} ${src.alsoOn.length === 1 ? "names" : "name"} it too`
      : ""
  }`;

export type SheetTone = "ok" | "bad" | "warn" | "q";

export interface StatusItem {
  key: string;
  tone: SheetTone;
  text: string;
  /** Said under "Check before you…" */
  risk: boolean;
}

/** "Build, Unit tests and 2 more" */
export function namesWords(names: string[], total: number): string {
  const shown = names.slice(0, 3);
  const more = Math.max(0, total - shown.length);
  return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
}

/** What GitHub says about it now, in the sheet's order */
export function statusItems(s: PullSheet): StatusItem[] {
  const out: StatusItem[] = [];
  const c = s.checks;
  if (s.cross)
    out.push({
      key: "fork",
      tone: "warn",
      text: `It comes from a fork, not from a branch of ${s.repo}`,
      risk: true,
    });
  if (c.failed > 0) {
    const names = s.failing.length
      ? `: ${namesWords(s.failing, c.failed)}`
      : "";
    out.push({
      key: "failing",
      tone: "bad",
      text: `${plural(c.failed, "check", "checks")} failing${names}`,
      risk: true,
    });
  }
  if (c.running > 0)
    out.push({
      key: "running",
      tone: "warn",
      text: `${plural(c.running, "check", "checks")} still running`,
      risk: true,
    });
  if (c.total === 0)
    out.push({
      key: "checks",
      tone: "q",
      text: "No checks on this commit",
      risk: false,
    });
  else if (c.failed === 0 && c.running === 0)
    out.push({
      key: "checks",
      tone: "ok",
      text:
        c.passed !== c.total
          ? `${c.passed} of ${c.total} checks passed`
          : c.total === 1
            ? "1 check passed"
            : `All ${c.total} checks passed`,
      risk: false,
    });
  if (s.threadsOpen === null)
    out.push({
      key: "threads",
      tone: "q",
      text: "Threads couldn't be read",
      risk: false,
    });
  else if (s.threadsOpen > 0)
    out.push({
      key: "threads",
      tone: "warn",
      text: `${plural(s.threadsOpen, "thread", "threads")} not resolved`,
      risk: true,
    });
  else
    out.push({
      key: "threads",
      tone: "ok",
      text: "No open threads",
      risk: false,
    });
  if (s.mergeable === "yes")
    out.push({
      key: "conflicts",
      tone: "ok",
      text: `No conflicts with ${s.base}`,
      risk: false,
    });
  else if (s.mergeable === "conflicts")
    out.push({
      key: "conflicts",
      tone: "bad",
      text: `It has conflicts with ${s.base}`,
      risk: true,
    });
  else
    out.push({
      key: "conflicts",
      tone: "q",
      text: "GitHub hasn't worked out yet whether it can merge",
      risk: false,
    });
  if (s.review === "approved")
    out.push({ key: "review", tone: "ok", text: "Approved", risk: false });
  else if (s.review === "changes_requested")
    out.push({
      key: "review",
      tone: "warn",
      text: "Changes were requested",
      risk: true,
    });
  else if (s.review === "review_required")
    out.push({
      key: "review",
      tone: "q",
      text: "No approving review yet",
      risk: false,
    });
  if (s.action === "merge" && s.rule)
    out.push({
      key: "rule",
      tone: "warn",
      text: `A rule on ${s.base} may stop the merge`,
      risk: true,
    });
  if (s.behind)
    out.push({
      key: "behind",
      tone: "q",
      text: `It is behind ${s.base}`,
      risk: false,
    });
  return out;
}

export const hasRisk = (s: PullSheet) => statusItems(s).some((i) => i.risk);

export function statusHeading(s: PullSheet): string {
  if (!hasRisk(s)) return "GitHub says now";
  return s.action === "approve"
    ? "Check before you approve"
    : "Check before you merge";
}

/**
 * The confirm button names the risk: "Merge with 1 check failing and 3
 * threads open", "Approve from a fork"
 */
export function riskLabel(verb: string, s: PullSheet): string {
  const parts: string[] = [];
  if (s.checks.failed > 0)
    parts.push(`${plural(s.checks.failed, "check", "checks")} failing`);
  if (s.checks.running > 0)
    parts.push(`${plural(s.checks.running, "check", "checks")} still running`);
  if (s.threadsOpen && s.threadsOpen > 0)
    parts.push(`${plural(s.threadsOpen, "thread", "threads")} open`);
  if (s.review === "changes_requested") parts.push("changes requested");
  if (s.mergeable === "conflicts") parts.push("conflicts");
  if (s.action === "merge" && s.rule) parts.push(`a rule on ${s.base}`);
  const fork = s.cross ? " from a fork" : "";
  const risk = parts.length ? ` with ${parts.slice(0, 2).join(" and ")}` : "";
  return `${verb}${fork}${risk}`;
}

/**
 * The button takes the warning tone whenever the box above it does, so
 * the two never disagree
 */
export const labelIsRisky = (verb: string, s: PullSheet) =>
  hasRisk(s) || riskLabel(verb, s) !== verb;

export const confirmVerb = (action: WriteAction) =>
  action === "approve" ? "Approve" : "Merge";

/** The method a merge sheet starts on: the last pick here if still allowed */
export function defaultMethod(
  methods: readonly MergeMethod[],
  stored: MergeMethod | null
): MergeMethod | null {
  if (stored && methods.includes(stored)) return stored;
  if (methods.includes("squash")) return "squash";
  return methods[0] ?? null;
}

/** Only the allowed ones, in the one order */
export const methodOptions = (methods: readonly MergeMethod[]) =>
  MERGE_METHODS.filter((m) => methods.includes(m));

export const onlyMethodLine = (m: MergeMethod) =>
  `${methodName(m)}, the only way this repository allows`;

/** How the branch row reads: a fork's stays, GitHub's own setting, or the tick */
export type BranchChoice = "fork" | "auto" | "tick";

export function branchChoice(s: PullSheet): BranchChoice {
  if (s.cross || (s.merge && !s.merge.canDelete)) return "fork";
  if (s.merge?.deleteOnMerge) return "auto";
  return "tick";
}

/** "From duo/x into main", or "From main on a fork into main" */
export const branchesLine = (
  s: Pick<PullSheet, "branch" | "base" | "cross">
) =>
  s.cross
    ? `From ${s.branch} on a fork into ${s.base}`
    : `From ${s.branch} into ${s.base}`;

/** Above the GitHub text in the sheet: it is the pull request's own words */
export const TITLE_ROW = "Title on GitHub";
/** A title longer than this is folded to two lines with Show all */
export const TITLE_FOLD = 90;
export const SHOW_ALL = "Show all";
export const SHOW_LESS = "Show less";

/** Under an enabled Merge when GitHub lists reasons it isn't ready */
export const MERGE_MUTED_LINE =
  "GitHub lists reasons it isn't ready. You can still merge after checking them.";

/** The block's heading once it can't be merged: only what was done here */
export const FROM_AGENTOS = "From AgentOS";

export const OPEN_ON_GITHUB = "Open on GitHub";

export const FORK_BRANCH_LINE = "A fork's branch stays as it is";
export const AUTO_DELETE_LINE =
  "GitHub deletes the branch after merging, a setting of this repository";
export const DELETE_LABEL = "Delete the branch after merging";
export const deleteHint = (branch: string) =>
  `Deletes ${branch} on GitHub. Copies on your machines stay.`;

/**
 * What will happen, said just above the button: what each way of merging
 * does to the base branch in plain words, the branch, and that it is final
 */
export function whatHappens(
  s: PullSheet,
  method: MergeMethod | null,
  deleteBranch: boolean
): string {
  if (s.action === "approve")
    return `GitHub will add your approving review to commit ${sha7(s.headSha)}.`;
  const its = `its ${commitsWords(s.commits, s.commitsMore)}`;
  let line =
    method === "rebase"
      ? `GitHub will copy ${its} onto ${s.base} one by one, with no extra commit.`
      : method === "merge"
        ? `GitHub will add ${its} to ${s.base} as they are, plus one commit that records the merge.`
        : `GitHub will put all its changes on ${s.base} as one new commit.`;
  if (deleteBranch) line += ` Then it deletes the branch ${s.branch}.`;
  return `${line} This can't be undone from AgentOS.`;
}

/** Where the merge's own delete tick is sent as true */
export const sendsDelete = (s: PullSheet, ticked: boolean) =>
  ticked && branchChoice(s) === "tick";
