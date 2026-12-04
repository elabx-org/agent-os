/**
 * Auto-fix failing checks: when a pull request a chat here wrote has a
 * failing check on a new head commit, AgentOS sends that chat the same note
 * "Send to the chat" would put in its message box, once per commit, at most
 * three times, only while the chat is idle. The owner turns it on per pull
 * request; it is off until then. This file is the rule: what to do on a
 * poll, which words to show, when to stop and what to tell the owner. Pure
 * and client-safe: the server (lib/pulls/autofix.ts) passes in what it read.
 */

import { cleanLine } from "../runs/draft";
import { checkDraft, type CheckDraftInput } from "./draft";
import { stripHidden } from "./text";

/** Tries per pull request each time the owner turns it on */
export const AUTOFIX_MAX_TRIES = 3;

/** The switch's label, wherever it shows */
export const AUTOFIX_LABEL = "Auto-fix failing checks";

/** Turning it on was refused: no AgentOS sign-in on this server */
export const AUTOFIX_SIGN_IN_LINE =
  "Turning on auto-fix needs sign-in set up on this server, so a coding agent can't do it in your name.";

export const AUTOFIX_NOT_OFFERED_LINE =
  "Auto-fix can't be turned on for this pull request now.";

/** What turning it on means, asked once before it goes on */
export const AUTOFIX_CONFIRM =
  "When a check fails on a new commit, AgentOS sends the failure to the chat that wrote this pull request, as Send to the chat would, and the chat works on it without asking you first. Once per commit, only while the chat is idle, at most 3 times. It never changes the chat's permissions, never answers its questions, and never sends to a chat in Full access. Merge and approve still need you. You can turn it off at any time.";

/** The list's chip on a pull request it is on for */
export const AUTOFIX_CHIP = "Auto-fix";

/** The same, read out with the row */
export const AUTOFIX_SPOKEN = "auto-fix on";

/**
 * off: never turned on, or the owner turned it off. on: on, nothing to do.
 * waiting_idle: a failing commit, the chat is busy or asking. waiting_chat:
 * the chat isn't running (stopped, settled, paused). waiting_full: the chat
 * is in Full access, which auto-fix never sends to. sent: a try went and
 * its commit is still the head. fixed and stopped: done until turned on again
 */
export type AutofixState =
  | "off"
  | "on"
  | "waiting_idle"
  | "waiting_chat"
  | "waiting_full"
  | "sent"
  | "fixed"
  | "stopped";

export type AutofixStop =
  | "three_tries"
  | "merged"
  | "closed"
  | "owner"
  | "chat_gone"
  | "not_allowed"
  | "send_failed";

/** One pull request's auto-fix, as stored (table pr_autofix) */
export interface AutofixRecord {
  /** owner/name as GitHub spells it */
  repo: string;
  number: number;
  /** The chat it sends to: the one that wrote it, when it was turned on */
  sessionId: string;
  /** When the owner turned it on; null while it is off */
  onAt: number | null;
  state: AutofixState;
  /** Tries since it was last turned on */
  tries: number;
  /** Every head commit already sent, ever: none is sent twice */
  tried: string[];
  /** When the last try went */
  lastAt: number | null;
  /** Why it stopped, in plain words */
  why: string | null;
  stopKind: AutofixStop | null;
  updatedAt: number;
}

export const isOn = (r: Pick<AutofixRecord, "onAt">) => r.onAt !== null;

/** What the poller knows of the pull request on this pass */
export interface PrFacts {
  status: "open" | "merged" | "closed";
  /** The head commit, 40 lowercase hex; null when gh didn't say */
  headSha: string | null;
  /** The failed checks on the head commit */
  failing: FailedCheck[];
  /** Checks still running on it */
  running: number;
  total: number;
}

export interface FailedCheck {
  name: string;
  workflow: string | null;
  /** GitHub's word for it: FAILURE, TIMED_OUT, … */
  conclusion: string;
}

/**
 * The chat, as the server sees it now. idle: it may take a message. busy:
 * working, asking, waiting on a permission prompt, half-typed, or a screen
 * it can't read. not_running: its terminal isn't there, or it is settled or
 * paused (handed off). full_access: its permission mode is Full access, or
 * one is waiting to apply. gone: deleted or moved to another machine.
 * not_allowed: this server no longer lets chats act by themselves
 */
export type ChatFacts =
  | "idle"
  | "busy"
  | "not_running"
  | "full_access"
  | "gone"
  | "not_allowed";

export type AutofixStep =
  | { do: "nothing" }
  | {
      do: "save";
      next: AutofixRecord;
      /** One notice for the owner, or null */
      tell: AutofixNotice | null;
    }
  | {
      do: "send";
      next: AutofixRecord;
      /** 1 to 3 */
      tryNo: number;
      sha: string;
      failing: FailedCheck[];
    };

export interface AutofixNotice {
  title: string;
  body: string;
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** A check's name as the owner reads it: hidden characters out, one line */
export const nameText = (name: string) =>
  cleanLine(stripHidden(name), 80).replace(/\s+/g, " ").trim() || "a check";

/** "Unit tests", "Unit tests and Lint", "Unit tests, Lint and 2 more" */
export function namesText(names: readonly string[]): string {
  const clean = [...new Set(names.map(nameText))];
  if (clean.length === 0) return "a check";
  if (clean.length === 1) return clean[0];
  if (clean.length <= 3)
    return `${clean.slice(0, -1).join(", ")} and ${clean[clean.length - 1]}`;
  return `${clean.slice(0, 2).join(", ")} and ${clean.length - 2} more`;
}

/** The words for why it stopped */
export function stopWhy(kind: AutofixStop, failing: string[] = []): string {
  switch (kind) {
    case "three_tries":
      return `${namesText(failing)} still failing`;
    case "merged":
      return "the pull request was merged";
    case "closed":
      return "the pull request was closed";
    case "owner":
      return "you turned it off";
    case "chat_gone":
      return "the chat that wrote it is gone";
    case "not_allowed":
      return "sessions on this server may no longer act by themselves";
    case "send_failed":
      return "AgentOS couldn't type the message into the chat";
  }
}

/** The owner's notice when it stops, is fixed, or waits on the chat */
export function stopNotice(
  r: Pick<AutofixRecord, "number" | "tries">,
  kind: AutofixStop | "fixed" | "waiting_chat" | "waiting_full",
  why: string
): AutofixNotice {
  const n = `#${r.number}`;
  if (kind === "fixed")
    return {
      title: `Auto-fix: checks pass on ${n}`,
      body: `Fixed after ${plural(r.tries, "try", "tries")}. Auto-fix is off for it now.`,
    };
  if (kind === "waiting_chat")
    return {
      title: `Auto-fix is waiting on ${n}`,
      body: "A check failed, but the chat that wrote it isn't running. Auto-fix doesn't start it. Open the chat to go on.",
    };
  if (kind === "waiting_full")
    return {
      title: `Auto-fix is waiting on ${n}`,
      body: "A check failed, but the chat is in Full access. Auto-fix never sends to a chat in Full access.",
    };
  const after =
    kind === "three_tries" ? ` after ${plural(r.tries, "try", "tries")}` : "";
  return {
    title: `Auto-fix stopped${after} on ${n}`,
    body: `${why.charAt(0).toUpperCase()}${why.slice(1)}.`,
  };
}

function stop(
  r: AutofixRecord,
  kind: AutofixStop,
  now: number,
  failing: string[] = []
): AutofixStep {
  const why = stopWhy(kind, failing);
  return {
    do: "save",
    next: {
      ...r,
      onAt: null,
      state: "stopped",
      why,
      stopKind: kind,
      updatedAt: now,
    },
    tell: stopNotice(r, kind, why),
  };
}

/** Saved quietly when the state changes; nothing when it is the same */
function quietly(r: AutofixRecord, state: AutofixState, now: number) {
  return r.state === state
    ? ({ do: "nothing" } as const)
    : ({
        do: "save",
        next: { ...r, state, why: null, stopKind: null, updatedAt: now },
        tell: null,
      } as const);
}

/** Saved with one notice, only on the way in */
function waiting(
  r: AutofixRecord,
  state: "waiting_chat" | "waiting_full",
  now: number
): AutofixStep {
  if (r.state === state) return { do: "nothing" };
  return {
    do: "save",
    next: { ...r, state, why: null, stopKind: null, updatedAt: now },
    tell: stopNotice(r, state, ""),
  };
}

/**
 * What to do on this pass. `pr` is null when the poller didn't see the
 * pull request (its chat isn't polled, or gh didn't answer). The send
 * itself is the caller's: it claims the try, sends, and puts it back if
 * the chat turned out not to be ready
 */
export function decideAutofix(
  r: AutofixRecord,
  pr: PrFacts | null,
  chat: ChatFacts,
  now: number
): AutofixStep {
  if (!isOn(r)) return { do: "nothing" };
  if (chat === "gone") return stop(r, "chat_gone", now);
  if (!pr) {
    // Nothing known of its checks: only a chat that stopped is worth saying
    return chat === "not_running"
      ? waiting(r, "waiting_chat", now)
      : { do: "nothing" };
  }
  if (pr.status === "merged") return stop(r, "merged", now);
  if (pr.status === "closed") return stop(r, "closed", now);

  if (pr.failing.length === 0) {
    // A try went and its fix passed: fixed, the count kept
    if (r.tries > 0 && pr.running === 0 && pr.total > 0) {
      return {
        do: "save",
        next: {
          ...r,
          onAt: null,
          state: "fixed",
          why: null,
          stopKind: null,
          updatedAt: now,
        },
        tell: stopNotice(r, "fixed", ""),
      };
    }
    // Checks still running after a try: the try's line stays
    if (r.tries > 0) return { do: "nothing" };
    return quietly(r, "on", now);
  }

  const sha = pr.headSha;
  if (!sha) return { do: "nothing" };
  // This commit was sent already: wait for the chat's next push
  if (r.tried.includes(sha)) return { do: "nothing" };
  const names = pr.failing.map((f) => f.name);
  if (r.tries >= AUTOFIX_MAX_TRIES) return stop(r, "three_tries", now, names);
  switch (chat) {
    case "not_allowed":
      return stop(r, "not_allowed", now);
    case "not_running":
      return waiting(r, "waiting_chat", now);
    case "full_access":
      return waiting(r, "waiting_full", now);
    case "busy":
      return quietly(r, "waiting_idle", now);
    case "idle":
      return {
        do: "send",
        tryNo: r.tries + 1,
        sha,
        failing: pr.failing,
        next: {
          ...r,
          state: "sent",
          tries: r.tries + 1,
          tried: [...r.tried, sha],
          lastAt: now,
          why: null,
          stopKind: null,
          updatedAt: now,
        },
      };
  }
}

/** Turned on by the owner: tries start again, tried commits are kept */
export function turnedOn(
  r: AutofixRecord | null,
  key: { repo: string; number: number; sessionId: string },
  now: number
): AutofixRecord {
  return {
    repo: key.repo,
    number: key.number,
    sessionId: key.sessionId,
    onAt: now,
    state: "on",
    tries: 0,
    tried: r?.tried ?? [],
    lastAt: null,
    why: null,
    stopKind: null,
    updatedAt: now,
  };
}

/** Turned off by the owner, at once, whatever it was doing */
export function turnedOff(r: AutofixRecord, now: number): AutofixRecord {
  return {
    ...r,
    onAt: null,
    state: "off",
    why: stopWhy("owner"),
    stopKind: "owner",
    updatedAt: now,
  };
}

/** The first line of an auto-sent message: AgentOS's own words, as Send's notes start */
export const autofixFirstLine = (tryNo: number) =>
  `AgentOS: sent automatically by auto-fix, try ${tryNo} of ${AUTOFIX_MAX_TRIES}. Fix what fails and push a new commit. The owner turned this on for this pull request.`;

/**
 * The message a try sends: one line saying it was sent automatically, then
 * exactly the note "Send to the chat" makes for the first failing check
 * (lib/pulls/draft.ts), then the other failing checks' names, fenced as
 * GitHub's text
 */
export function autofixMessage(
  tryNo: number,
  draft: CheckDraftInput,
  others: readonly FailedCheck[]
): string {
  const parts = [autofixFirstLine(tryNo), checkDraft(draft)];
  const names = others.slice(0, 10).map((o) => nameText(o.name));
  if (names.length) {
    const body = names.join("\n");
    const fence = "`".repeat(
      Math.max(3, ...[...body.matchAll(/`+/g)].map((m) => m[0].length + 1))
    );
    parts.push(
      `${plural(others.length, "other check", "other checks")} failed on the same commit:\n${fence}text\n${body}\n${fence}`
    );
  }
  return parts.join("\n");
}

// What the pull request's page shows

/** Why the switch isn't offered, or null when it is */
export type AutofixBlock =
  | "no_chat"
  | "machine_chat"
  | "not_allowed"
  | "poller_off"
  | "fork"
  | "not_open";

/** GET /api/pulls/view's auto-fix part */
export interface AutofixView {
  /** The switch may be turned on (off is always possible) */
  offer: boolean;
  block: AutofixBlock | null;
  on: boolean;
  state: AutofixState;
  tries: number;
  lastAt: number | null;
  why: string | null;
  stopKind: AutofixStop | null;
}

/** The line under a switch that can't be turned on */
export function blockLine(block: AutofixBlock, hubName: string): string {
  switch (block) {
    case "no_chat":
      return "Only for a pull request a chat here wrote.";
    case "machine_chat":
      return `Only for a chat on ${hubName}. The chat that wrote this one is on a linked machine.`;
    case "not_allowed":
      return `Turn on "Let sessions run commands on this server by themselves" in Settings, Machines first.`;
    case "poller_off":
      return `Turn on "PR checks" in Settings, Labs first. Auto-fix uses what it reads.`;
    case "fork":
      return "Not for a pull request from a fork.";
    case "not_open":
      return "Only for an open pull request.";
  }
}

const minutesAgo = (at: number, now: number) => {
  const m = Math.floor(Math.max(0, now - at) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
};

/** The status line in plain words */
export function autofixLine(
  v: Pick<AutofixView, "state" | "tries" | "lastAt" | "why" | "stopKind">,
  now: number
): string {
  switch (v.state) {
    case "off":
      return "Off";
    case "on":
      return "On, nothing failing";
    case "waiting_idle":
      return "Waiting for the chat to be idle";
    case "waiting_chat":
      return "Waiting: the chat isn't running";
    case "waiting_full":
      return "Waiting: the chat is in Full access, which auto-fix never sends to";
    case "sent":
      return `Try ${v.tries} of ${AUTOFIX_MAX_TRIES} sent ${v.lastAt === null ? "" : minutesAgo(v.lastAt, now)}`.trim();
    case "fixed":
      return `Fixed after ${plural(v.tries, "try", "tries")}`;
    case "stopped": {
      const why = v.why ?? "it stopped";
      return v.stopKind === "three_tries"
        ? `Stopped after ${plural(v.tries, "try", "tries")}: ${why}`
        : `Stopped: ${why}`;
    }
  }
}

/** The view of a record (or of none) with what the page may offer */
export function autofixView(
  r: AutofixRecord | null,
  block: AutofixBlock | null
): AutofixView {
  return {
    offer: block === null,
    block,
    on: !!r && isOn(r),
    state: r?.state ?? "off",
    tries: r?.tries ?? 0,
    lastAt: r?.lastAt ?? null,
    why: r?.why ?? null,
    stopKind: r?.stopKind ?? null,
  };
}

/**
 * Why the switch isn't offered for this pull request, or null. Only for an
 * open pull request (not a fork's) with a chat on this server, while PR
 * checks is on and this server lets sessions act by themselves
 */
export function autofixBlock(i: {
  open: boolean;
  cross: boolean;
  chatMachine: string | null;
  hubId: string;
  allowed: boolean;
  pollerOn: boolean;
}): AutofixBlock | null {
  if (!i.open) return "not_open";
  if (i.cross) return "fork";
  if (i.chatMachine === null) return "no_chat";
  if (i.chatMachine !== i.hubId) return "machine_chat";
  if (!i.pollerOn) return "poller_off";
  if (!i.allowed) return "not_allowed";
  return null;
}

// What the poller's gh pr list said, read for auto-fix

/** One gh statusCheckRollup entry with the names auto-fix reads */
export interface RollupEntry {
  __typename?: string;
  name?: string | null;
  context?: string | null;
  workflowName?: string | null;
  status?: string | null;
  conclusion?: string | null;
  state?: string | null;
}

const FAILED = new Set([
  "FAILURE",
  "ERROR",
  "CANCELLED",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
]);
const RUNNING = new Set([
  "QUEUED",
  "IN_PROGRESS",
  "PENDING",
  "WAITING",
  "REQUESTED",
  "EXPECTED",
]);

/** The rollup's failed checks and how many still run, as lib/pr.ts folds it */
export function rollupFacts(
  rollup: readonly RollupEntry[] | null | undefined
): Pick<PrFacts, "failing" | "running" | "total"> {
  const out: Pick<PrFacts, "failing" | "running" | "total"> = {
    failing: [],
    running: 0,
    total: 0,
  };
  if (!Array.isArray(rollup)) return out;
  const up = (v: string | null | undefined) => (v || "").toUpperCase();
  for (const c of rollup) {
    if (!c || typeof c !== "object") continue;
    out.total++;
    const failed = FAILED.has(up(c.conclusion)) || FAILED.has(up(c.state));
    if (failed) {
      out.failing.push({
        name:
          (typeof c.name === "string" && c.name) ||
          (typeof c.context === "string" && c.context) ||
          "a check",
        workflow:
          typeof c.workflowName === "string" && c.workflowName
            ? c.workflowName
            : null,
        conclusion: up(c.conclusion) || up(c.state) || "FAILURE",
      });
      continue;
    }
    if (
      RUNNING.has(up(c.state)) ||
      RUNNING.has(up(c.status)) ||
      (!!c.status && up(c.status) !== "COMPLETED")
    )
      out.running++;
  }
  return out;
}

/** owner/name from a https://github.com/<owner>/<name>/pull/<n> link */
export function slugOfPrUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const m =
    /^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)\/pull\/\d+$/.exec(
      url
    );
  return m ? m[1] : null;
}
