/**
 * Limited detection as a lib/session-watch.ts subscriber (no poll of its
 * own): at the end of a turn (running -> idle/waiting) it reads the screen
 * and Claude's status for a limit and marks the session (push `limited`); on
 * the next busy edge it clears it (push `resumed` when it had been resumed
 * at the reset). Started from lib/tickers.ts. Never types into a session.
 *
 * Labs' limitCard turns detection on too (with flag `limits` off), and its
 * phone notice goes once per limit event for every chat that hit it
 * (lib/limits/notice.ts); each chat still gets its own history line.
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { getDb, queries, type Session } from "../db";
import { readClaudeState, type ClaudeStatus } from "../claude-state";
import {
  cachedClaudeUsage,
  getClaudeUsage,
  type UsageResponse,
} from "../claude-usage";
import { stripAnsi } from "../session-ready";
import { onEdge, wantWatch, type WatchEdge } from "../session-watch";
import { getFlags } from "../flags";
import { formatReset } from "../usage-reset";
import { isWatching, readPushConfig } from "../push/config";
import { sendPush, type PushMessage } from "../push/send";
import { recordNotification, setDelivered } from "../push/history";
import {
  limitFromStatus,
  limitFromUsage,
  parseLimitScreen,
  resolveUntil,
  usageResetFor,
  type DetectedLimit,
} from "./detect";
import { queueStore } from "../queue/store";
import { limitStore, type LimitStore } from "./store";
import { limitKindLabel, limitStateOf, type LimitKind } from "./types";
import { createLimitNotices, type LimitNotices } from "./notice";
import { limitWhere, logContinue, type ContinueLogHead } from "./continue-log";
import { continueStopWords } from "./card";
import { usageAccountFor } from "../ai-accounts/server";

const execFileAsync = promisify(execFile);

/** How often limited sessions with no known reset ask the usage cache */
const FILL_MS = 60_000;
/** A hook notification this much older than the turn's start is old */
const NOTE_SLACK_MS = 5_000;

type Notify = Pick<PushMessage, "kind" | "title" | "body" | "sessionId">;

export interface LimitWatchDeps {
  session(id: string): Session | undefined;
  /**
   * The session as notifications name it ("project · session"); the title
   * leads with the event, like the watcher's ("Limited · …"), which the
   * Needs you history reads as "<session> limited"
   */
  title(session: Session): string;
  /** The bottom of the pane, ANSI stripped */
  screen(tmuxName: string): Promise<string[] | null>;
  /** Claude's status line and its last hook notification */
  claude(sessionId: string): {
    status: ClaudeStatus | null;
    notification: { message: string | null; at: number } | null;
  };
  /**
   * The usage API's last figures, without asking: those of the chat's AI
   * account (Labs' accounts), the default's when none is given
   */
  usage(session?: Session): UsageResponse | null;
  store: Pick<
    LimitStore,
    "markLimited" | "clearLimited" | "setUntil" | "listLimited"
  >;
  /**
   * Records the event; sends it when its event toggle is on, unless
   * `recordOnly` (limitCard: the grouped notice goes instead)
   */
  notify(
    message: Notify,
    event: "limited" | "resumed",
    opts?: { recordOnly?: boolean }
  ): void;
  /** Labs' limitCard */
  cardOn?(): boolean;
  /** limitCard: the one phone notice for a limit event (lib/limits/notice.ts) */
  gather?(
    chat: { sessionId: string; title: string },
    kind: LimitKind,
    until: number | null,
    /** The chat's AI account: a limit on one isn't another's */
    account?: string | null
  ): void;
  /**
   * limitCard: a "continue" for this limit was typed in (its queue item
   * sending or sent since `since`), so a busy edge is its turn, not the
   * owner's
   */
  continueSent?(sessionId: string, since: number): boolean;
  /** limitCard: a line in the chat's history */
  log?(sessionId: string, head: ContinueLogHead, body: string): void;
  now(): number;
  /**
   * Cancels the session's pending resume items; how many there were. Busy
   * again without them (the user went on): a scheduled "continue" would
   * land in a session that already continued
   */
  dropResumes?(sessionId: string): number;
  /** Flag `limits`: off, no turn end marks a session (clearing still runs) */
  enabled?(): boolean;
  /**
   * Asks the usage API now (rate limited in lib/claude-usage.ts): the limit
   * words were on screen but the cached figures didn't say a window is full
   */
  refreshUsage?(session?: Session): Promise<UsageResponse | null>;
}

async function capture(tmuxName: string): Promise<string[] | null> {
  try {
    // -J joins wrapped lines, so a narrow pane doesn't split the message
    const { stdout } = await execFileAsync("tmux", [
      "capture-pane",
      "-p",
      "-J",
      "-t",
      `=${tmuxName}:`,
    ]);
    return stdout.replace(/\n+$/, "").split("\n").map(stripAnsi);
  } catch {
    return null;
  }
}

function notify(
  message: Notify,
  event: "limited" | "resumed",
  opts: { recordOnly?: boolean } = {}
): void {
  const entry = recordNotification(message);
  if (opts.recordOnly) return;
  if (process.env.AGENTOS_DISABLE_PUSH === "1") return;
  const config = readPushConfig();
  const channels = config.ntfy.enabled || config.apns.enabled;
  if (!channels || !config.events[event]) return;
  if (message.sessionId && isWatching(message.sessionId)) return;
  sendPush({ ...message }).then((report) => {
    console.log(`[limits] ${message.title}:`, JSON.stringify(report));
    setDelivered(entry.id, report);
  });
}

const notices = globalThis as unknown as {
  __agentosLimitNotices?: LimitNotices;
};

/** The phone side of the grouped notice: the `limited` switch, Title only */
function sendGrouped(message: Notify): void {
  if (process.env.AGENTOS_DISABLE_PUSH === "1") return;
  const config = readPushConfig();
  const channels = config.ntfy.enabled || config.apns.enabled;
  if (!channels || !config.events.limited) return;
  // One chat, on screen right now: the owner sees it already
  if (message.sessionId && isWatching(message.sessionId)) return;
  sendPush({ ...message }).then((report) =>
    console.log(`[limits] ${message.title}:`, JSON.stringify(report))
  );
}

function liveNotices(): LimitNotices {
  return (notices.__agentosLimitNotices ??= createLimitNotices({
    send: sendGrouped,
    now: Date.now,
    later: (fn, ms) => {
      setTimeout(fn, ms).unref();
    },
  }));
}

function defaultDeps(): LimitWatchDeps {
  return {
    session: (id) => queries.getSession(getDb()).get(id) as Session | undefined,
    title: limitWhere,
    screen: capture,
    claude: (id) => {
      const state = readClaudeState(id);
      return { status: state.status, notification: state.notification };
    },
    usage: (session) =>
      cachedClaudeUsage(session ? usageAccountFor(session) : null),
    store: limitStore(),
    notify,
    now: Date.now,
    dropResumes,
    enabled: () => {
      const flags = getFlags();
      return flags.limits || flags.limitCard;
    },
    cardOn: () => getFlags().limitCard,
    gather: (chat, kind, until, account) =>
      liveNotices().add(chat, kind, until, account),
    log: logContinue,
    continueSent: (sessionId, since) =>
      !!getDb()
        .prepare(
          `SELECT 1 FROM session_queue WHERE session_id = ? AND kind = 'resume'
             AND status IN ('sending', 'sent') AND created_at >= ? LIMIT 1`
        )
        .get(sessionId, since),
    refreshUsage: async (session) => {
      const account = session ? usageAccountFor(session) : null;
      await getClaudeUsage(account);
      return cachedClaudeUsage(account);
    },
  };
}

function dropResumes(sessionId: string): number {
  const queue = queueStore();
  const pending = queue
    .listQueue(sessionId)
    .filter((i) => i.kind === "resume" && i.status === "pending");
  for (const item of pending) queue.cancelItem(sessionId, item.id);
  return pending.length;
}

/** "Claude hit the session limit · resets 3:40 pm" */
export function limitedBody(
  kind: LimitKind,
  until: number | null,
  now: number
): string {
  const head = `Claude hit the ${limitKindLabel(kind)}`;
  if (until === null) return head;
  const at = formatReset(new Date(until).toISOString(), {
    style: "long",
    now: new Date(now),
  });
  return at ? `${head} · resets ${at}` : head;
}

/** The status line carries rate limit figures */
function hasFigures(status: ClaudeStatus | null): boolean {
  const rates = status?.rate_limits;
  return (
    !!rates &&
    Object.values(rates).some((r) => typeof r?.used_percentage === "number")
  );
}

/**
 * What the end of a turn shows, from the screen, the hook's last
 * notification and the status line, with the reset from the best source
 */
export function detectLimit(input: {
  screen: readonly string[] | null;
  notification: { message: string | null; at: number } | null;
  /** When the turn began: an older notification isn't this turn's */
  turnStart: number;
  status: ClaudeStatus | null;
  usage: UsageResponse | null;
  now: number;
  /**
   * limitCard: the reset the pane shows wins, then the usage reader's
   * window, then the status line. Otherwise the status line first
   */
  screenFirst?: boolean;
}): DetectedLimit | null {
  const { now } = input;
  const at = new Date(now);
  const fromNote =
    input.notification?.message &&
    input.notification.at >= input.turnStart - NOTE_SLACK_MS
      ? parseLimitScreen([input.notification.message], at)
      : null;
  const fromScreen =
    (input.screen && parseLimitScreen(input.screen, at)) || fromNote;
  // The status line alone is a hint, not a limit: Claude carries on past
  // 100% with extra usage, and every turn end would mark it again
  if (!fromScreen) return null;
  let fromStatus = limitFromStatus(input.status?.rate_limits ?? null);
  // A full window that has already reset is an old reading
  if (fromStatus && fromStatus.until !== null && fromStatus.until <= now)
    fromStatus = null;
  // Words on the screen could be anything that quotes them: with figures to
  // ask, one of them must say a window is full too
  if (
    !fromNote &&
    !fromStatus &&
    !limitFromUsage(input.usage, now) &&
    (hasFigures(input.status) || input.usage !== null)
  )
    return null;

  let kind = fromScreen.kind;
  if (kind === "unknown") {
    kind = fromStatus?.kind ?? limitFromUsage(input.usage, now)?.kind ?? kind;
  }
  const ahead = (ms: number | null | undefined) =>
    typeof ms === "number" && ms > now ? ms : null;
  const status = fromStatus?.kind === kind ? ahead(fromStatus.until) : null;
  const usage = usageResetFor(input.usage, kind, now);
  const screen = ahead(fromScreen.until);
  const until = input.screenFirst
    ? (screen ?? usage ?? status)
    : resolveUntil({ status, usage, screen });
  return { kind, until };
}

/**
 * A resume was typed in (the dispatcher): over, as on its busy edge, which
 * a short turn can slip between two looks of the watch
 */
export function markResumed(
  sessionId: string,
  deps: LimitWatchDeps = defaultDeps()
): Promise<void> {
  const session = deps.session(sessionId);
  if (!session) return Promise.resolve();
  return handleLimitEdge(
    {
      tmuxName: session.tmux_name,
      sessionId,
      from: "idle",
      to: "running",
      workedMs: 0,
      at: deps.now(),
    },
    deps
  );
}

/** One edge, with the deps injectable for the tests */
export async function handleLimitEdge(
  edge: WatchEdge,
  deps: LimitWatchDeps = defaultDeps()
): Promise<void> {
  if (edge.to === "gone") return;
  if (edge.to === "running") {
    const session = deps.session(edge.sessionId);
    if (!session) return;
    // Still pending: this turn isn't the resume, the user went on first (a
    // Resume now held by a prompt too, which no longer has its limit)
    const dropped = deps.dropResumes?.(session.id) ?? 0;
    if (session.limited_at === null) return;
    const card = deps.cardOn?.() ?? false;
    const resumedAtReset =
      session.resume_policy === "at_reset" &&
      !dropped &&
      (!card ||
        !deps.continueSent ||
        deps.continueSent(session.id, session.limited_at));
    deps.store.clearLimited(session.id);
    if (resumedAtReset) {
      const kind = limitStateOf(session).kind;
      deps.notify(
        {
          kind: "resumed",
          sessionId: session.id,
          title: `Resumed · ${deps.title(session)}`,
          body: card
            ? `Sent "continue" after the ${limitKindLabel(kind)} reset`
            : `Resumed after the ${limitKindLabel(kind)}`,
        },
        "resumed"
      );
    } else if (card && session.resume_policy === "at_reset") {
      // Its "continue" was still waiting: the owner went on first
      deps.log?.(session.id, "Not continued", continueStopWords("went_on"));
    }
    return;
  }
  if (edge.from !== "running") return;
  if (deps.enabled && !deps.enabled()) return;

  const session = deps.session(edge.sessionId);
  if (!session || (session.agent_type || "claude") !== "claude") return;
  const now = deps.now();
  const claude = deps.claude(session.id);
  const input = {
    screen: await deps.screen(edge.tmuxName),
    notification: claude.notification,
    turnStart: edge.at - edge.workedMs,
    status: claude.status,
    usage: deps.usage(session),
    now,
    screenFirst: deps.cardOn?.() ?? false,
  };
  let found = detectLimit(input);
  // The words without a full window in the cached figures: ask once more,
  // they may be older than the limit
  if (
    !found &&
    deps.refreshUsage &&
    parseLimitScreen(input.screen ?? [], new Date(now))
  ) {
    found = detectLimit({ ...input, usage: await deps.refreshUsage(session) });
  }
  if (!found) return;

  const state = limitStateOf(session, now);
  if (state.limited && state.kind === found.kind) {
    // Already marked for this limit: only learn its reset if new
    if (state.limitedUntil === null && found.until !== null)
      deps.store.setUntil(session.id, found.until);
    return;
  }
  deps.store.markLimited(session.id, {
    at: now,
    until: found.until,
    kind: found.kind,
  });
  const card = deps.cardOn?.() ?? false;
  deps.notify(
    {
      kind: "limited",
      sessionId: session.id,
      title: `Limited · ${deps.title(session)}`,
      body: limitedBody(found.kind, found.until, now),
    },
    "limited",
    { recordOnly: card && !!deps.gather }
  );
  if (card)
    deps.gather?.(
      { sessionId: session.id, title: deps.title(session) },
      found.kind,
      found.until,
      session.ai_account ?? null
    );
}

/**
 * Limited sessions whose reset no source said yet take it from the usage
 * API's figures once those have it, each from its own AI account's (Labs'
 * accounts). `refresh` asks the API (rate limited in lib/claude-usage.ts)
 * for a chat still waiting, once per account
 */
export async function fillUntil(
  deps: Pick<LimitWatchDeps, "store" | "usage" | "now"> = defaultDeps(),
  refresh: (session: Session) => Promise<unknown> = (session) =>
    getClaudeUsage(usageAccountFor(session))
): Promise<number> {
  const now = deps.now();
  const waiting = deps.store
    .listLimited()
    .filter((s) => s.limited_until === null);
  if (!waiting.length) return 0;
  const known = (s: Session) => {
    const usage = deps.usage(s);
    const kind = limitStateOf(s, now).kind ?? "unknown";
    return kind === "unknown"
      ? (limitFromUsage(usage, now)?.until ?? null)
      : usageResetFor(usage, kind, now);
  };
  const asked = new Set<string>();
  for (const s of waiting) {
    const account = s.ai_account ?? "";
    if (asked.has(account) || known(s) !== null) continue;
    asked.add(account);
    await refresh(s);
  }
  let filled = 0;
  for (const session of waiting) {
    const until = known(session);
    if (until === null) continue;
    deps.store.setUntil(session.id, until);
    filled++;
  }
  return filled;
}

const shared = globalThis as unknown as { __agentosLimitWatch?: boolean };

/** Subscribes to the session watch once; later calls do nothing */
export function startLimitWatch(): void {
  if (shared.__agentosLimitWatch) return;
  shared.__agentosLimitWatch = true;
  onEdge((edge) => {
    handleLimitEdge(edge).catch((error) =>
      console.error("[limits] watch:", error)
    );
  });
  wantWatch(() => true);
  setInterval(() => {
    fillUntil().catch((error) => console.error("[limits] reset:", error));
  }, FILL_MS).unref();
}
