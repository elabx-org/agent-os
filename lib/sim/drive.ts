/**
 * Who drives a simulator: the driving lock as a pure state machine, one per
 * device, held by its stream session. The owner's first touch drives; one
 * gesture at a time; driving moves to whichever of the owner's devices
 * touched last; a chat's drive (step 2D) ends at the owner's first touch,
 * which itself presses nothing. No timers inside: the session asks
 * nextDeadline and sends a tick.
 *
 * In this slice only the owner's viewers send input. The chat states,
 * chatWait, handback, driveSwitchOff and chatEnded exist here and in the
 * tests only; nothing can produce a chat event yet.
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
  | { t: "chatWait"; sessionId: string; waiting: boolean }
  | { t: "chatEnded"; sessionId: string }
  | { t: "driveSwitchOff" }
  | { t: "tick"; at: number }
  /** One of the owner's viewers closed (not a reconnect of the same page) */
  | { t: "ownerViewerGone"; viewerId: string; at: number };

export type Refusal = "owner_driving" | "busy_other_chat" | "not_allowed";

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

export const initialDrive = (): DriveState => ({
  driver: { kind: "none" },
  gesture: null,
  swallow: null,
  ownerViewers: 0,
  ownerGoneAt: null,
  lastOwnerInput: 0,
  chatWaiting: [],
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
    changed: !sameDriver(before.driver, state.driver),
  };
}

function owner(viewerId: string, client: SimClient, at: number): Driver {
  return { kind: "owner", viewerId, client, since: at };
}

export function step(s: DriveState, e: DriveEvent): Decision {
  switch (e.t) {
    case "ownerInput": {
      const next: DriveState = { ...s, lastOwnerInput: e.at };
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
      return decide(s, { ...s, driver: NONE, gesture: null, swallow: null });
    case "chatInput": {
      const d = s.driver;
      if (d.kind === "owner") return decide(s, s, { refuse: "owner_driving" });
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
          chatWaiting: s.chatWaiting.filter((id) => id !== e.sessionId),
        },
        { forward: true }
      );
    }
    case "chatWait": {
      const rest = s.chatWaiting.filter((id) => id !== e.sessionId);
      return decide(s, {
        ...s,
        chatWaiting: e.waiting ? [...rest, e.sessionId] : rest,
      });
    }
    case "chatEnded": {
      const waiting = s.chatWaiting.filter((id) => id !== e.sessionId);
      if (s.driver.kind === "chat" && s.driver.sessionId === e.sessionId)
        return decide(
          s,
          { ...s, driver: NONE, chatWaiting: waiting },
          { cancelInput: true }
        );
      return decide(s, { ...s, chatWaiting: waiting });
    }
    case "driveSwitchOff":
      if (s.driver.kind === "chat")
        return decide(s, { ...s, driver: NONE }, { cancelInput: true });
      return decide(s, s);
    case "tick": {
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
        return decide(s, { ...s, driver: NONE }, { cancelInput: true });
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
  const d = s.driver;
  if (d.kind === "owner") {
    const times: number[] = [];
    if (s.ownerViewers === 0 && s.ownerGoneAt !== null)
      times.push(s.ownerGoneAt + OWNER_GONE_MS);
    if (s.chatWaiting.length === 0)
      times.push(Math.max(s.lastOwnerInput, d.since) + OWNER_IDLE_MS);
    return times.length ? Math.min(...times) : null;
  }
  if (d.kind === "chat") return d.lastInput + CHAT_IDLE_MS;
  return null;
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
    if (d.viewerId === forViewerId)
      return {
        kind: "owner",
        you: true,
        label:
          s.chatWaiting.length > 0
            ? "You are driving · Claude waits"
            : "You are driving",
        hint: null,
      };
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
      label: `Claude is driving · from ${d.hubName} chat '${d.title}'`.slice(
        0,
        120
      ),
      hint: null,
    };
  return {
    kind: "none",
    you: false,
    label: "No one is driving",
    hint: "Touch the picture to drive",
  };
}
