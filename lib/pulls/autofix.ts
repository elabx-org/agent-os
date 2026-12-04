/**
 * Auto-fix failing checks, the server's part (rules in autofix-rules.ts).
 * It runs only inside the PR poller's pass (lib/pr-poller.ts), with no
 * timer of its own, and reads what that pass already read: the head commit
 * and its check rollup from `gh pr list`. Only on a pass that sends does it
 * read GitHub again, once, for the first failing check's summary and log
 * (the same read "Send to the chat" makes). The message goes in through the
 * server's send queue (lib/queue/dispatcher.ts sendOrQueue, sendNow), which
 * reads the chat twice and sends only while it is idle; nothing else is
 * typed, no prompt is answered, the permission mode is never changed.
 * Hub only. Server only.
 */

import { HUB_TARGET } from "../machine-marker";
import type { Session } from "../db";
import {
  autofixBlock,
  autofixMessage,
  autofixView,
  decideAutofix,
  stopNotice,
  stopWhy,
  turnedOff,
  turnedOn,
  type AutofixNotice,
  type AutofixRecord,
  type AutofixView,
  type ChatFacts,
  type PrFacts,
} from "./autofix-rules";
import { autofixStore, type AutofixStore } from "./autofix-store";
import { slugKey, type PullItem } from "./types";

/** One pull request the poller saw this pass, with the chat it matched */
export interface PolledPull {
  sessionId: string;
  slug: string;
  number: number;
  title: string;
  branch: string;
  facts: PrFacts;
}

/** A failing check's own words, as "Send to the chat" reads them */
export interface CheckDetail {
  title: string | null;
  summary: string | null;
  tail: string[];
}

export interface AutofixDeps {
  store: AutofixStore;
  now(): number;
  /** Labs' Pull requests and PR checks on, and this is the hub */
  on(): boolean;
  /** This server lets sessions act by themselves (Settings, Machines) */
  allowed(): boolean;
  getSession(id: string): Session | null;
  /** The chat's terminal is there */
  running(session: Session): Promise<boolean>;
  /** Ready for a message now (lib/session-ready.ts); its hold reason when not */
  ready(
    session: Session
  ): Promise<{ ready: boolean; holdReason: string | null }>;
  /** The live permission mode its agent reports, when known */
  liveMode(session: Session): string | null;
  checkDetail(
    slug: string,
    number: number,
    name: string
  ): Promise<CheckDetail | null>;
  /** "sent", or "not_ready" when nothing went; throws when typing failed */
  send(session: Session, text: string): Promise<"sent" | "not_ready">;
  tell(notice: AutofixNotice, sessionId: string, push: boolean): void;
}

const FULL = "bypassPermissions";

/** Full access now, or waiting to apply: auto-fix never sends to it */
export function inFullAccess(
  s: Pick<Session, "permission_mode" | "permission_pending" | "auto_approve">,
  live: string | null
): boolean {
  return (
    s.permission_mode === FULL ||
    s.permission_pending === FULL ||
    !!s.auto_approve ||
    live === FULL
  );
}

/**
 * The chat's facts. The cheap ones first; its screen is read only when a
 * send could follow (`full`)
 */
export async function chatFacts(
  session: Session | null,
  deps: Pick<AutofixDeps, "allowed" | "running" | "ready" | "liveMode">,
  full: boolean
): Promise<ChatFacts> {
  if (!session || session.moved_to) return "gone";
  if (session.settled_at || session.paused_at) return "not_running";
  if (!full) return "busy";
  if (!(await deps.running(session))) return "not_running";
  if (!deps.allowed()) return "not_allowed";
  if (inFullAccess(session, deps.liveMode(session))) return "full_access";
  // A mode change waiting for the next idle goes first, by itself
  if (session.permission_pending) return "busy";
  const r = await deps.ready(session);
  if (r.ready) return "idle";
  if (r.holdReason === "paused" || r.holdReason === "settled")
    return "not_running";
  return "busy";
}

/** What one pass did, for the poller's log and the tests */
export interface AutofixReport {
  sent: number;
  told: number;
}

/**
 * One pass over every pull request auto-fix is on for. `seen`: what the
 * poller read this pass (empty when gh couldn't answer)
 */
export async function autofixPass(
  seen: readonly PolledPull[],
  deps: AutofixDeps
): Promise<AutofixReport> {
  const report: AutofixReport = { sent: 0, told: 0 };
  if (!deps.on()) return report;
  for (const rec of deps.store.listOn()) {
    try {
      await one(rec, seen, deps, report);
    } catch (error) {
      console.error("[autofix]", error);
    }
  }
  return report;
}

async function one(
  rec: AutofixRecord,
  seen: readonly PolledPull[],
  deps: AutofixDeps,
  report: AutofixReport
): Promise<void> {
  const polled =
    seen.find(
      (p) =>
        p.sessionId === rec.sessionId &&
        slugKey(p.slug) === slugKey(rec.repo) &&
        p.number === rec.number
    ) ?? null;
  const session = deps.getSession(rec.sessionId);
  const facts = polled?.facts ?? null;
  // The chat's screen is read only when a send could follow
  const couldSend =
    !!facts &&
    facts.status === "open" &&
    facts.failing.length > 0 &&
    !!facts.headSha &&
    !rec.tried.includes(facts.headSha);
  const chat = await chatFacts(session, deps, couldSend);
  const now = deps.now();
  const step = decideAutofix(rec, facts, chat, now);
  if (step.do === "nothing") return;
  if (step.do === "save") {
    if (deps.store.replace(rec, step.next) && step.tell) {
      deps.tell(step.tell, rec.sessionId, true);
      report.told++;
    }
    return;
  }

  // A send: the message first (one GitHub read), then the claim, then the send
  const [first, ...others] = step.failing;
  const detail = polled
    ? await deps
        .checkDetail(polled.slug, rec.number, first.name)
        .catch(() => null)
    : null;
  const text = autofixMessage(
    step.tryNo,
    {
      slug: polled?.slug ?? rec.repo,
      number: rec.number,
      title: polled?.title ?? "",
      branch: polled?.branch ?? "",
      sha: step.sha,
      check: {
        name: first.name,
        workflow: first.workflow,
        conclusion: first.conclusion.toLowerCase(),
        title: detail?.title ?? null,
        summary: detail?.summary ?? null,
        tail: detail?.tail ?? [],
      },
    },
    others
  );
  // Written as tried before anything is typed: a restart never sends it again
  // (and the owner turning it off in between wins)
  if (!session || !deps.store.replace(rec, step.next)) return;
  let result: "sent" | "not_ready";
  try {
    result = await deps.send(session, text);
  } catch (error) {
    console.error("[autofix] send:", error);
    const why = stopWhy("send_failed");
    const stopped: AutofixRecord = {
      ...step.next,
      onAt: null,
      state: "stopped",
      why,
      stopKind: "send_failed",
      updatedAt: deps.now(),
    };
    if (deps.store.replace(step.next, stopped)) {
      deps.tell(stopNotice(step.next, "send_failed", why), rec.sessionId, true);
      report.told++;
    }
    return;
  }
  if (result === "not_ready") {
    // Nothing went: the try and the commit are given back, and it waits
    deps.store.replace(step.next, {
      ...rec,
      state: "waiting_idle",
      updatedAt: deps.now(),
    });
    return;
  }
  report.sent++;
}

// The owner's switch (POST /api/pulls/autofix) and the page's view

export type SwitchAnswer =
  | { ok: true; view: AutofixView }
  | { ok: false; status: 409; error: string; view: AutofixView };

export interface SwitchFacts {
  pull: Pick<PullItem, "repo" | "number" | "cross" | "chat">;
  open: boolean;
  allowed: boolean;
  pollerOn: boolean;
}

/** The block for a pull request as the page reads it */
export function blockFor(f: SwitchFacts) {
  return autofixBlock({
    open: f.open,
    cross: f.pull.cross,
    chatMachine: f.pull.chat?.machine.id ?? null,
    hubId: HUB_TARGET,
    allowed: f.allowed,
    pollerOn: f.pollerOn,
  });
}

/** The page's auto-fix part for one pull request */
export function viewFor(
  f: SwitchFacts,
  store: AutofixStore = autofixStore()
): AutofixView {
  return autofixView(store.get(f.pull.repo, f.pull.number), blockFor(f));
}

/** Turns it off, at once, whatever it was doing; nothing read from GitHub */
export function switchOff(
  repo: string,
  number: number,
  now: number,
  tell: AutofixDeps["tell"],
  store: AutofixStore = autofixStore()
): AutofixRecord | null {
  const rec = store.get(repo, number);
  if (!rec || rec.onAt === null) return rec;
  const off = turnedOff(rec, now);
  store.put(off);
  // The owner did it: kept in the list, not pushed
  tell(stopNotice(rec, "owner", stopWhy("owner")), rec.sessionId, false);
  return off;
}

/** Turns it on, only when offered, for the chat the server matched */
export function switchOn(
  f: SwitchFacts,
  now: number,
  store: AutofixStore = autofixStore()
): SwitchAnswer {
  const rec = store.get(f.pull.repo, f.pull.number);
  const block = blockFor(f);
  if (block !== null || !f.pull.chat) {
    return {
      ok: false,
      status: 409,
      error: "not_offered",
      view: autofixView(rec, block),
    };
  }
  if (rec && rec.onAt !== null && rec.sessionId === f.pull.chat.sessionId)
    return { ok: true, view: autofixView(rec, block) };
  const next = turnedOn(
    rec,
    {
      repo: slugKey(f.pull.repo),
      number: f.pull.number,
      sessionId: f.pull.chat.sessionId,
    },
    now
  );
  store.put(next);
  return { ok: true, view: autofixView(next, block) };
}

/** "repo#number" (lowercase) of every pull request it is on for, for the list's chip */
export function onKeys(store: AutofixStore = autofixStore()): Set<string> {
  return new Set(store.listOn().map((r) => `${slugKey(r.repo)}#${r.number}`));
}
