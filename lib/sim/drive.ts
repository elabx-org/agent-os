/**
 * Who drives a simulator: the driving lock as a pure state machine, one per
 * device, held by its stream session. The owner's first touch drives; one
 * gesture at a time; driving moves to whichever of the owner's devices
 * touched last; a chat's drive (step 2D) ends at the owner's first touch,
 * which itself presses nothing. No timers inside: the session asks
 * nextDeadline and sends a tick.
 *
 * Step 4 (lib/sim/chat-mac.ts): chats drive through chatInput, and the
 * owner always wins. Any owner input ends a chat's drive at once (and its
 * in-flight input is cancelled); a chat is then held off for OWNER_HOLD_MS
 * unless the owner hands back, and a chat's screenshot is held for
 * OWNER_TYPED_MS after the owner types (chatLook). A refused chat only
 * waits; it never takes the screen.
 */
import type { DriverView, SimClient } from "./protocol";

export type Driver =
  | { kind: "none" }
  | { kind: "owner"; viewerId: string; client: SimClient; since: number }
  | {
      kind: "chat";
      sessionId: string;
      title: string;
      hubName: string;
      since: number;
      lastInput: number;
    };

export interface DriveState {
  driver: Driver;
  /** A touch held down: only its own viewer's moves and up count */
  gesture: { viewerId: string } | null;
  /** The takeover touch: dropped until its up */
  swallow: { viewerId: string } | null;
  ownerViewers: number;
  ownerGoneAt: number | null;
  lastOwnerInput: number;
  chatWaiting: string[];
  /** The owner's last key or typed text: a chat's screenshot waits after it */
  lastOwnerType: number;
  /** The owner pressed Hand back: the hold after their input ends */
  handedBackAt: number;
  /** Who waits, by session: the name the bar shows, and when it last asked */
  waitTitles: Record<string, { title: string; at: number }>;
  /**
   * The chat whose drive ended last, and why: the bar says so for a while
   * ("Toolbar fix stopped driving") until the owner or a chat drives
   */
  lastChat?: LastChat | null;
}

/** Why a chat's drive ended: idle, out of unwatched time, or chats turned off */
export type ChatEndWhy = "done" | "unwatched" | "off";

export interface LastChat {
  title: string;
  why: ChatEndWhy;
  at: number;
}

export type OwnerInput = "down" | "move" | "up" | "key" | "text" | "button";

export type DriveEvent =
  | {
      t: "ownerInput";
      viewerId: string;
      client: SimClient;
      input: OwnerInput;
      at: number;
    }
  | { t: "ownerViewers"; count: number; at: number }
  | { t: "ownerHandback"; viewerId: string; at: number }
  | {
      t: "chatInput";
      sessionId: string;
      title: string;
      hubName: string;
      canDrive: boolean;
      at: number;
    }
  | {
      t: "chatWait";
      sessionId: string;
      waiting: boolean;
      title?: string;
      at?: number;
    }
  | {
      t: "chatEnded";
      sessionId: string;
      /** With at: the bar notes that this chat stopped, and why */
      why?: ChatEndWhy;
      title?: string;
      at?: number;
    }
  | { t: "driveSwitchOff"; at?: number }
  | { t: "tick"; at: number }
  /** One of the owner's viewers closed (not a reconnect of the same page) */
  | { t: "ownerViewerGone"; viewerId: string; at: number }
  /** Take over (the bar's button): the owner drives, nothing is pressed */
  | { t: "ownerTake"; viewerId: string; client: SimClient; at: number };

export type Refusal =
  | "owner_driving"
  | "busy_other_chat"
  | "not_allowed"
  | "owner_hold";

export interface Decision {
  state: DriveState;
  /** Send this input on to the helper */
  forward: boolean;
  /** Send INPUT_CANCEL first (a chat's swipe or text stops) */
  cancelInput: boolean;
  refuse: Refusal | null;
  /** The driver changed: tell every viewer */
  changed: boolean;
}

export const OWNER_GONE_MS = 60_000;
export const OWNER_IDLE_MS = 10 * 60_000;
export const CHAT_IDLE_MS = 60_000;
/** A chat is refused this long after any owner input (unless handed back) */
export const OWNER_HOLD_MS = 15_000;
/** A chat's screenshot is held this long after the owner's key or text */
export const OWNER_TYPED_MS = 30_000;
/** A refused or displaced chat counts as waiting this long */
export const CHAT_WAIT_MS = 120_000;
/** What a chat is told to wait while the owner holds the lock */
export const OWNER_LOCK_RETRY_S = 30;
/** ...and while the owner's typing is still going in */
export const OWNER_TYPING_RETRY_S = 5;
/** How long the bar says which chat stopped driving, and why */
export const LAST_CHAT_SHOW_MS = 10 * 60_000;

export const initialDrive = (): DriveState => ({
  driver: { kind: "none" },
  gesture: null,
  swallow: null,
  ownerViewers: 0,
  ownerGoneAt: null,
  lastOwnerInput: 0,
  chatWaiting: [],
  lastOwnerType: 0,
  handedBackAt: 0,
  waitTitles: {},
});

const NONE: Driver = { kind: "none" };

function sameDriver(a: Driver, b: Driver): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "owner" && b.kind === "owner")
    return a.viewerId === b.viewerId;
  if (a.kind === "chat" && b.kind === "chat")
    return a.sessionId === b.sessionId;
  return true;
}

function decide(
  before: DriveState,
  state: DriveState,
  o: Partial<Omit<Decision, "state" | "changed">> = {}
): Decision {
  return {
    state,
    forward: o.forward ?? false,
    cancelInput: o.cancelInput ?? false,
    refuse: o.refuse ?? null,
    changed:
      !sameDriver(before.driver, state.driver) ||
      (before.lastChat ?? null) !== (state.lastChat ?? null),
  };
}

function owner(viewerId: string, client: SimClient, at: number): Driver {
  return { kind: "owner", viewerId, client, since: at };
}

/** A chat that lost the screen (or was refused) now waits, with its name */
function withWaiter(
  s: DriveState,
  sessionId: string,
  title: string | undefined,
  at: number | undefined
): Pick<DriveState, "chatWaiting" | "waitTitles"> {
  const rest = s.chatWaiting.filter((id) => id !== sessionId);
  const waitTitles = { ...s.waitTitles };
  if (title !== undefined && at !== undefined)
    waitTitles[sessionId] = { title, at };
  return { chatWaiting: [...rest, sessionId], waitTitles };
}

function withoutWaiter(
  s: DriveState,
  sessionId: string
): Pick<DriveState, "chatWaiting" | "waitTitles"> {
  if (!(sessionId in s.waitTitles))
    return {
      chatWaiting: s.chatWaiting.filter((id) => id !== sessionId),
      waitTitles: s.waitTitles,
    };
  const waitTitles = { ...s.waitTitles };
  delete waitTitles[sessionId];
  return {
    chatWaiting: s.chatWaiting.filter((id) => id !== sessionId),
    waitTitles,
  };
}

/** The oldest time a waiter's wait runs out; null when none has a time */
function waitExpiry(s: DriveState): number | null {
  let min: number | null = null;
  for (const id of s.chatWaiting) {
    const w = s.waitTitles[id];
    if (!w) continue;
    const t = w.at + CHAT_WAIT_MS;
    if (min === null || t < min) min = t;
  }
  return min;
}

/** The owner's hold after their last input applies now */
const ownerHeld = (s: DriveState, at: number) =>
  s.lastOwnerInput > 0 &&
  s.lastOwnerInput > s.handedBackAt &&
  at < s.lastOwnerInput + OWNER_HOLD_MS;

export function step(s: DriveState, e: DriveEvent): Decision {
  switch (e.t) {
    case "ownerInput": {
      const next: DriveState = { ...s, lastOwnerInput: e.at };
      if (e.input === "key" || e.input === "text") next.lastOwnerType = e.at;
      if (s.lastChat) next.lastChat = null;
      // The takeover touch presses nothing, down to its own up
      if (s.swallow?.viewerId === e.viewerId) {
        if (e.input === "move") return decide(s, next);
        if (e.input === "up") return decide(s, { ...next, swallow: null });
      }
      const d = s.driver;
      if (d.kind === "chat") {
        // Rule 4: the owner's touch only takes over
        next.driver = owner(e.viewerId, e.client, e.at);
        next.gesture = null;
        next.swallow = e.input === "down" ? { viewerId: e.viewerId } : null;
        Object.assign(next, withWaiter(s, d.sessionId, d.title, e.at));
        return decide(s, next, { cancelInput: true });
      }
      if (d.kind === "owner" && d.viewerId !== e.viewerId) {
        // Rule 3: one gesture at a time
        if (s.gesture && s.gesture.viewerId !== e.viewerId)
          return decide(s, next);
        // A stray move or up from a viewer with no gesture of its own
        if (e.input === "move" || e.input === "up") return decide(s, next);
        next.driver = owner(e.viewerId, e.client, e.at);
      } else if (d.kind === "none") {
        // Rule 1: the first input wins; a move or up alone isn't one
        if (e.input === "move" || e.input === "up") return decide(s, next);
        next.driver = owner(e.viewerId, e.client, e.at);
      }
      if (e.input === "down") next.gesture = { viewerId: e.viewerId };
      if (e.input === "up" && s.gesture?.viewerId === e.viewerId)
        next.gesture = null;
      if (
        (e.input === "move" || e.input === "up") &&
        s.gesture?.viewerId !== e.viewerId
      )
        return decide(s, next);
      return decide(s, next, { forward: true });
    }
    case "ownerViewers": {
      const next: DriveState = {
        ...s,
        ownerViewers: Math.max(0, e.count),
        ownerGoneAt: e.count > 0 ? null : (s.ownerGoneAt ?? e.at),
      };
      return decide(s, next);
    }
    case "ownerHandback":
      if (s.driver.kind !== "owner") return decide(s, s);
      return decide(s, {
        ...s,
        driver: NONE,
        gesture: null,
        swallow: null,
        handedBackAt: e.at,
      });
    case "ownerTake": {
      const d = s.driver;
      if (d.kind === "chat")
        return decide(
          s,
          {
            ...s,
            driver: owner(e.viewerId, e.client, e.at),
            gesture: null,
            swallow: null,
            lastOwnerInput: e.at,
            ...withWaiter(s, d.sessionId, d.title, e.at),
          },
          { cancelInput: true }
        );
      if (d.kind === "owner" && d.viewerId === e.viewerId) return decide(s, s);
      // Another viewer's finger is down: it finishes first
      if (s.gesture && s.gesture.viewerId !== e.viewerId) return decide(s, s);
      return decide(s, {
        ...s,
        driver: owner(e.viewerId, e.client, e.at),
        lastOwnerInput: e.at,
        ...(s.lastChat ? { lastChat: null } : {}),
      });
    }
    case "chatInput": {
      const d = s.driver;
      if (d.kind === "owner") return decide(s, s, { refuse: "owner_driving" });
      if (ownerHeld(s, e.at)) return decide(s, s, { refuse: "owner_hold" });
      if (d.kind === "chat") {
        if (d.sessionId !== e.sessionId)
          return decide(s, s, { refuse: "busy_other_chat" });
        if (!e.canDrive) return decide(s, s, { refuse: "not_allowed" });
        return decide(
          s,
          { ...s, driver: { ...d, lastInput: e.at } },
          { forward: true }
        );
      }
      if (!e.canDrive) return decide(s, s, { refuse: "not_allowed" });
      return decide(
        s,
        {
          ...s,
          driver: {
            kind: "chat",
            sessionId: e.sessionId,
            title: e.title,
            hubName: e.hubName,
            since: e.at,
            lastInput: e.at,
          },
          ...withoutWaiter(s, e.sessionId),
          ...(s.lastChat ? { lastChat: null } : {}),
        },
        { forward: true }
      );
    }
    case "chatWait":
      return decide(s, {
        ...s,
        ...(e.waiting
          ? withWaiter(s, e.sessionId, e.title, e.at)
          : withoutWaiter(s, e.sessionId)),
      });
    case "chatEnded": {
      const waiting = withoutWaiter(s, e.sessionId);
      const d = s.driver;
      const drove = d.kind === "chat" && d.sessionId === e.sessionId;
      // The bar says which chat stopped, and why (only with a time to end it)
      const ended =
        e.at !== undefined && (drove || e.why === "unwatched")
          ? {
              lastChat: {
                title: e.title ?? (d.kind === "chat" ? d.title : "A chat"),
                why: e.why ?? "done",
                at: e.at,
              } as LastChat,
            }
          : {};
      if (drove)
        return decide(
          s,
          { ...s, driver: NONE, ...waiting, ...ended },
          { cancelInput: true }
        );
      return decide(s, { ...s, ...waiting, ...ended });
    }
    case "driveSwitchOff":
      if (s.driver.kind === "chat")
        return decide(
          s,
          {
            ...s,
            driver: NONE,
            ...(e.at !== undefined
              ? {
                  lastChat: {
                    title: s.driver.title,
                    why: "off" as const,
                    at: e.at,
                  },
                }
              : {}),
          },
          { cancelInput: true }
        );
      return decide(s, s);
    case "tick": {
      const expiry = waitExpiry(s);
      if (expiry !== null && e.at >= expiry) {
        // Waits that ran out: the owner's idle rule applies again
        const waitTitles = { ...s.waitTitles };
        const gone = new Set<string>();
        for (const id of s.chatWaiting) {
          const w = waitTitles[id];
          if (w && e.at >= w.at + CHAT_WAIT_MS) {
            gone.add(id);
            delete waitTitles[id];
          }
        }
        s = {
          ...s,
          chatWaiting: s.chatWaiting.filter((id) => !gone.has(id)),
          waitTitles,
        };
      }
      const d = s.driver;
      if (d.kind === "owner") {
        const gone =
          s.ownerViewers === 0 &&
          s.ownerGoneAt !== null &&
          e.at - s.ownerGoneAt >= OWNER_GONE_MS;
        const idle =
          s.chatWaiting.length === 0 &&
          e.at - Math.max(s.lastOwnerInput, d.since) >= OWNER_IDLE_MS;
        if (gone || idle)
          return decide(s, {
            ...s,
            driver: NONE,
            gesture: null,
            swallow: null,
          });
      }
      if (d.kind === "chat" && e.at - d.lastInput >= CHAT_IDLE_MS)
        return decide(
          s,
          {
            ...s,
            driver: NONE,
            lastChat: { title: d.title, why: "done", at: e.at },
          },
          { cancelInput: true }
        );
      // The bar's note about the last chat goes after a while
      if (s.lastChat && e.at >= s.lastChat.at + LAST_CHAT_SHOW_MS)
        return decide(s, { ...s, lastChat: null });
      return decide(s, s);
    }
    case "ownerViewerGone": {
      // The bar never names a window that is gone: its drive ends with it
      const next: DriveState = {
        ...s,
        gesture: s.gesture?.viewerId === e.viewerId ? null : s.gesture,
        swallow: s.swallow?.viewerId === e.viewerId ? null : s.swallow,
      };
      if (s.driver.kind === "owner" && s.driver.viewerId === e.viewerId)
        next.driver = NONE;
      return decide(s, next);
    }
  }
}

/** When the next tick could change something; null when nothing waits */
export function nextDeadline(s: DriveState): number | null {
  const base = driveDeadline(s);
  if (!s.lastChat) return base;
  const note = s.lastChat.at + LAST_CHAT_SHOW_MS;
  return base === null ? note : Math.min(base, note);
}

function driveDeadline(s: DriveState): number | null {
  const wait = waitExpiry(s);
  const d = s.driver;
  if (d.kind === "owner") {
    const times: number[] = [];
    if (s.ownerViewers === 0 && s.ownerGoneAt !== null)
      times.push(s.ownerGoneAt + OWNER_GONE_MS);
    if (s.chatWaiting.length === 0)
      times.push(Math.max(s.lastOwnerInput, d.since) + OWNER_IDLE_MS);
    if (wait !== null) times.push(wait);
    return times.length ? Math.min(...times) : null;
  }
  if (d.kind === "chat")
    return wait === null
      ? d.lastInput + CHAT_IDLE_MS
      : Math.min(d.lastInput + CHAT_IDLE_MS, wait);
  return wait;
}

const secondsTo = (until: number, at: number) =>
  Math.max(1, Math.ceil((until - at) / 1000));

/** How long a refused chat is told to wait, in seconds (at least 1) */
export function retryS(s: DriveState, refusal: Refusal, at: number): number {
  switch (refusal) {
    case "owner_hold":
      return secondsTo(s.lastOwnerInput + OWNER_HOLD_MS, at);
    case "busy_other_chat":
      return s.driver.kind === "chat"
        ? secondsTo(s.driver.lastInput + CHAT_IDLE_MS, at)
        : 1;
    default:
      return OWNER_LOCK_RETRY_S;
  }
}

/**
 * Whether a chat may look at the screen now: never while the owner drives,
 * within the hold after their input, within OWNER_TYPED_MS after they typed
 * (a hand back doesn't end that one: a password field looks like any other
 * screen), or while their typed text is still going in
 */
export function chatLook(
  s: DriveState,
  at: number,
  ownerTypingQueued: boolean
): { ok: true } | { refuse: "owner_driving" | "owner_hold"; retryS: number } {
  if (s.driver.kind === "owner")
    return { refuse: "owner_driving", retryS: OWNER_LOCK_RETRY_S };
  let until = 0;
  if (ownerHeld(s, at)) until = s.lastOwnerInput + OWNER_HOLD_MS;
  if (s.lastOwnerType > 0 && at < s.lastOwnerType + OWNER_TYPED_MS)
    until = Math.max(until, s.lastOwnerType + OWNER_TYPED_MS);
  if (until > at) return { refuse: "owner_hold", retryS: secondsTo(until, at) };
  if (ownerTypingQueued)
    return { refuse: "owner_hold", retryS: OWNER_TYPING_RETRY_S };
  return { ok: true };
}

const OTHER_PLACE: Record<SimClient, string> = {
  phone: "You are driving on your phone",
  duo: "You are driving on your iPhone Duo",
  desktop: "You are driving in another window",
  mac: "You are driving in the Mac app",
};

/** The driver bar's words for one viewer */
export function driverView(s: DriveState, forViewerId: string): DriverView {
  const d = s.driver;
  if (d.kind === "owner") {
    if (d.viewerId === forViewerId) {
      if (s.chatWaiting.length === 0)
        return {
          kind: "owner",
          you: true,
          label: "You are driving",
          hint: null,
        };
      const newest = s.chatWaiting[s.chatWaiting.length - 1];
      const title = s.waitTitles[newest]?.title.slice(0, 60) || "Claude";
      return {
        kind: "owner",
        you: true,
        label: `You are driving · ${title} waits`.slice(0, 120),
        hint: null,
        act: "give",
      };
    }
    return {
      kind: "owner",
      you: false,
      label: OTHER_PLACE[d.client],
      hint: "Touch the picture to drive here",
    };
  }
  if (d.kind === "chat")
    return {
      kind: "chat",
      you: false,
      label: `${d.title.slice(0, 60)} is driving`,
      hint: `From a chat on ${d.hubName}`.slice(0, 120),
      act: "take",
    };
  if (s.lastChat)
    return {
      kind: "none",
      you: false,
      label: "No one is driving",
      hint: lastChatHint(s.lastChat),
    };
  return {
    kind: "none",
    you: false,
    label: "No one is driving",
    hint: "Touch the picture to drive",
  };
}

/** What the bar says after a chat's drive ended (≤120 characters) */
export function lastChatHint(c: LastChat): string {
  const name = c.title.slice(0, 60) || "A chat";
  const why =
    c.why === "unwatched"
      ? `${name} stopped after 10 minutes with nobody watching`
      : c.why === "off"
        ? `${name} stopped: chats were turned off`
        : `${name} stopped driving`;
  return why.slice(0, 120);
}
