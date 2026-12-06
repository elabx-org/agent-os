/**
 * The owner's words for chats using the simulator (step 4): the switch in
 * Settings, its confirm and toasts, the sentence under the Mac's row, the
 * driver bar's button, and the sign outside the panel. Pure, so every state
 * is tested without a browser. Chat titles and device names are drawn as
 * text by React, never as HTML.
 */
import {
  SIGN_POLL_MS,
  type SimChatUse,
  type SimChatsHere,
} from "../chat-types";
import type { DriverView } from "../protocol";

export const CHAT_TEXT = {
  switchTitle: "Let chats use the simulator",
  switchOff: "Off: chats can't use the simulator through AgentOS.",
  switchOn: (hub: string, mac: string) =>
    `On: chats on ${hub} can use simulators on ${mac}. You always win the screen.`,
  confirmTitle: (mac: string) => `Let chats use the simulator on ${mac}?`,
  confirmMessage: (hub: string, mac: string) =>
    `Any chat on ${hub} will be able to see and start any simulator on ${mac}, stop the ones they started, take screenshots, tap, swipe, type, press Home or Lock, and open any app installed there. Installing an app also needs commands allowed for ${mac}, and only an app that the same chat's own run built there. When you touch the simulator, the chat stops at once and waits. Chats can't see the screen while you use it. A chat stops after 10 minutes with nobody watching. Every use is listed under Recent use. You can turn this off at any time.`,
  allow: "Allow",
  notNow: "Not now",
  savedOn: "Saved",
  savedOff: (mac: string) => `Chats can no longer use the simulator on ${mac}.`,
  failed: (mac: string) => `Couldn't change this for ${mac}. Try again.`,
  older: (mac: string, hub: string) =>
    `${mac} needs to update AgentOS before chats can use its simulator. It updates itself within a few minutes of ${hub}.`,
  needsAgents:
    'Chats also need "Let sessions on this server use it" turned on for this Mac.',
  /** Main's sentence, unchanged while the switch is off */
  ownerOnly: (mac: string) =>
    `Only you can watch and touch the simulator, from your own signed-in pages. Chats can't use it through AgentOS. A chat that runs commands on ${mac} can still use Apple's own simulator tools there.`,
  chatsOn: (hub: string, mac: string, installs: boolean) =>
    `Chats on ${hub} can see and start any simulator on ${mac}, stop the ones they started, take screenshots, tap, swipe, type, press Home or Lock, and open any app installed there. ${
      installs
        ? `They can also install an app their own run built on ${mac}.`
        : `Installing apps also needs commands allowed for ${mac}.`
    } Touch the simulator or press Take over and the chat stops at once; chats can't see the screen while you use it. A chat stops after 10 minutes with nobody watching. Every use is listed under Recent use.`,
  /** The Mac says on, but the owner never turned it on from here */
  macOnly: (mac: string) =>
    `${mac} says chats may use its simulator, but you didn't turn that on here, so chats still can't. Something on ${mac} may have changed it.`,
  clearMac: (mac: string) => `Turn it off on ${mac}`,
  /** The Mac can't be asked now, but the hub's half is on */
  away: (mac: string) =>
    `On. ${mac} can't be reached now: turning this off stops chats at once, even before ${mac} is back.`,
  takeOver: "Take over",
  handBack: "Hand back",
  openSimulator: "Open the simulator",
};

/** What the switch row shows, from the Mac's "here" answer */
export interface ChatSwitchView {
  /** The Mac is older and has no switch: off and disabled, with the note */
  older: boolean;
  on: boolean;
  detail: string;
  note: string | null;
  /** The Mac's half is on without the hub's: offer to turn it off there */
  clearMac: boolean;
  sentence: string;
}

export function chatSwitchView(
  chats: SimChatsHere | undefined,
  hub: string,
  mac: string,
  agents: boolean,
  /**
   * The hub's own half (SimTarget.chats): chats need both on, so a process
   * on the Mac can't turn them on by writing the Mac's half. Undefined
   * from an older hub, which has only the Mac's
   */
  hubOn?: boolean
): ChatSwitchView {
  if (!chats)
    return {
      older: true,
      on: false,
      detail: CHAT_TEXT.switchOff,
      note: CHAT_TEXT.older(mac, hub),
      clearMac: false,
      sentence: CHAT_TEXT.ownerOnly(mac),
    };
  if (!chats.on || hubOn === false)
    return {
      older: false,
      on: false,
      detail: CHAT_TEXT.switchOff,
      note: chats.on ? CHAT_TEXT.macOnly(mac) : null,
      clearMac: chats.on,
      sentence: CHAT_TEXT.ownerOnly(mac),
    };
  return {
    older: false,
    on: true,
    detail: CHAT_TEXT.switchOn(hub, mac),
    note: agents ? null : CHAT_TEXT.needsAgents,
    clearMac: false,
    sentence: CHAT_TEXT.chatsOn(hub, mac, chats.installs),
  };
}

/**
 * The switch while the Mac is offline, older or can't be reached: only
 * the hub's half can change, so it shows only while that half is on, to
 * turn chats off. Null when there is nothing to turn off
 */
export function chatSwitchAway(
  hubOn: boolean | undefined,
  mac: string
): { on: true; detail: string } | null {
  return hubOn === true ? { on: true, detail: CHAT_TEXT.away(mac) } : null;
}

/**
 * How often the sign asks which chats use a simulator: every 10 s for as
 * long as the session list's marker says one does, whatever the last
 * answer was (empty, or failed), so a new use always shows
 */
export function signPollMs(enabled: boolean): number | false {
  return enabled ? SIGN_POLL_MS : false;
}

/**
 * The desktop's own small sign: only where the sidebar's row is not on
 * screen (the home column closed, or the avatar rail in its place)
 */
export function deskSignShown(o: {
  desktop: boolean;
  homeOpen: boolean;
  rail: boolean;
}): boolean {
  return o.desktop && (!o.homeOpen || o.rail);
}

/**
 * The driver bar's words split for drawing: the strong part, the muted
 * rest ("You are driving" · "Toolbar fix waits"), and its button. A label
 * from an older Mac has no act and is drawn as before
 */
/** A line whose name may be cut, but never what it says about it */
export interface NamedLine {
  /** The chat's name: cut with an ellipsis when it doesn't fit */
  name: string;
  /** " is driving", " waits": always shown */
  tail: string;
}

/** "<name><tail>" split so the tail survives a narrow column */
export function namedLine(text: string, tail: string): NamedLine | null {
  return text.endsWith(tail) && text.length > tail.length
    ? { name: text.slice(0, -tail.length), tail }
    : null;
}

/** The tails the Mac's bar uses after a chat's drive ended (lib/sim/drive.ts) */
const STOPPED_TAILS = [
  " stopped driving",
  " stopped after 10 minutes with nobody watching",
  " stopped: chats were turned off",
];

export function driverParts(
  driver: DriverView | null,
  lookOnlyLabel: string | null
): {
  strong: string;
  rest: string | null;
  action: { act: "take" | "give"; label: string } | null;
  /** Drawn on two short lines: a chat's states, and the note after one */
  twoLines?: boolean;
  /** The strong line as a name and a tail that is never cut ("take") */
  strongNamed?: NamedLine;
  /** The muted line as a name and a tail that is never cut ("give") */
  restNamed?: NamedLine;
} {
  if (lookOnlyLabel !== null)
    return { strong: lookOnlyLabel, rest: null, action: null };
  const label = driver?.label ?? "No one is driving";
  const hint = driver?.hint ?? null;
  if (driver?.act === "give") {
    const at = label.indexOf(" · ");
    const rest = at > 0 ? label.slice(at + 3) || null : hint;
    const restNamed = rest ? namedLine(rest, " waits") : null;
    return {
      strong: at > 0 ? label.slice(0, at) : label,
      rest,
      action: { act: "give", label: CHAT_TEXT.handBack },
      ...(restNamed ? { restNamed } : {}),
    };
  }
  if (driver?.act === "take") {
    const strongNamed = namedLine(label, " is driving");
    return {
      strong: label,
      rest: hint,
      action: { act: "take", label: CHAT_TEXT.takeOver },
      ...(strongNamed ? { strongNamed } : {}),
    };
  }
  // After a chat's drive ended: "No one is driving" over "Toolbar fix
  // stopped driving", the name cut first
  if (driver?.kind === "none" && hint)
    for (const tail of STOPPED_TAILS) {
      const restNamed = namedLine(hint, tail);
      if (restNamed)
        return {
          strong: label,
          rest: hint,
          action: null,
          twoLines: true,
          restNamed,
        };
    }
  return { strong: label, rest: hint, action: null };
}

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const UDID_LIKE = /^[A-Za-z0-9-]{1,120}$/;
const clean = (v: unknown, n: number): string | null => {
  if (typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, "").trim();
  return s ? s.slice(0, n) : null;
};

/** The hub's answer read field by field; anything odd is left out */
/** How many Macs allow chats, from the hub's sign answer; null from an older hub */
export function parseAllowedMacs(v: unknown): number | null {
  const n = (v as { allowedMacs?: unknown } | null)?.allowedMacs;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 1000
    ? n
    : null;
}

export function parseChatUses(v: unknown): SimChatUse[] {
  if (!v || typeof v !== "object") return [];
  const uses = (v as { uses?: unknown }).uses;
  if (!Array.isArray(uses)) return [];
  const out: SimChatUse[] = [];
  for (const u of uses.slice(0, 10)) {
    if (!u || typeof u !== "object") continue;
    const r = u as Record<string, unknown>;
    const title = clean(r.title, 60);
    const machineName = clean(r.machineName, 120);
    const deviceName = clean(r.deviceName, 120);
    if (
      typeof r.session !== "string" ||
      !ID_RE.test(r.session) ||
      typeof r.machineId !== "string" ||
      !ID_RE.test(r.machineId) ||
      typeof r.device !== "string" ||
      !UDID_LIKE.test(r.device) ||
      !title ||
      !machineName ||
      !deviceName ||
      typeof r.since !== "number" ||
      typeof r.last !== "number"
    )
      continue;
    out.push({
      session: r.session,
      title,
      machineId: r.machineId,
      machineName,
      device: r.device,
      deviceName,
      since: r.since,
      last: r.last,
    });
  }
  return out;
}

/** The sign's words for the uses now (newest first); null with none */
export function signWords(
  uses: readonly SimChatUse[],
  /**
   * How many Macs allow chats: with one, the Mac's name is left out of the
   * short lines (it is always in the spoken name and the tooltip)
   */
  allowedMacs = 2
): {
  /** "Toolbar fix is using iPhone Air", or "2 chats are using simulators" */
  line: string;
  /** " on Mac Studio" (muted), when there is one use */
  where: string | null;
  /** The title bar's short form: "Toolbar fix on iPhone Air" */
  short: string;
  /** Two lines for a narrow sidebar: "Toolbar fix" over "Using iPhone Air on Mac Studio" */
  head: string;
  sub: string;
  /**
   * The title bar's pill: a name that may be cut and a tail that never is
   * ("Toolbar fix" + " is using iPhone Air"); null with several uses
   */
  pill: NamedLine | null;
  /** The home card's second line */
  cardSub: string;
  /** The spoken name of the sign */
  aria: string;
  /** Which one a click opens: the newest */
  open: SimChatUse;
} | null {
  const first = uses[0];
  if (!first) return null;
  const onMac = allowedMacs === 1 ? "" : ` on ${first.machineName}`;
  if (uses.length === 1)
    return {
      line: `${first.title} is using ${first.deviceName}`,
      where: ` on ${first.machineName}`,
      short: `${first.title} on ${first.deviceName}`,
      head: first.title,
      sub: `Using ${first.deviceName}${onMac}`,
      pill: { name: first.title, tail: ` is using ${first.deviceName}` },
      cardSub: `Using ${first.deviceName} on ${first.machineName}`,
      aria: `${first.title} is using ${first.deviceName} on ${first.machineName}. ${CHAT_TEXT.openSimulator}`,
      open: first,
    };
  const line = `${uses.length} chats are using simulators`;
  return {
    line,
    where: null,
    short: line,
    head: `${uses.length} chats`,
    sub: "Using simulators",
    pill: null,
    cardSub: CHAT_TEXT.openSimulator,
    aria: `${line}. ${first.title} is using ${first.deviceName} on ${first.machineName}. ${CHAT_TEXT.openSimulator}`,
    open: first,
  };
}

/** What a click on the sign opens: a Mac, and a simulator on it when known */
export interface SignOpen {
  machineId: string;
  device?: string;
}

/** A chat waiting for the owner to say which simulator it may use */
export interface SignAsk {
  session: string;
  title: string;
  machineId: string;
}

/** The hub's asks on the sign's answer, field by field; [] from an older hub */
export function parseSignAsks(v: unknown): SignAsk[] {
  const asks = (v as { asks?: unknown } | null)?.asks;
  if (!Array.isArray(asks)) return [];
  const out: SignAsk[] = [];
  for (const a of asks.slice(0, 10)) {
    if (!a || typeof a !== "object") continue;
    const r = a as Record<string, unknown>;
    const title = clean(r.title, 60);
    if (
      typeof r.session !== "string" ||
      !ID_RE.test(r.session) ||
      typeof r.machineId !== "string" ||
      !ID_RE.test(r.machineId) ||
      !title
    )
      continue;
    out.push({ session: r.session, title, machineId: r.machineId });
  }
  return out;
}

/**
 * The sign's words while chats wait for the owner's answer: it comes before
 * the uses, since only the owner can answer. null with none
 */
export function askSignWords(asks: readonly SignAsk[]):
  | (Omit<NonNullable<ReturnType<typeof signWords>>, "open"> & {
      open: SignOpen;
    })
  | null {
  const first = asks[0];
  if (!first) return null;
  const open = { machineId: first.machineId };
  if (asks.length === 1)
    return {
      line: `${first.title} asks which simulator it may use`,
      where: null,
      short: `${first.title} asks for a simulator`,
      head: first.title,
      sub: "Asks which simulator it may use",
      pill: { name: first.title, tail: " asks for a simulator" },
      cardSub: "Asks which simulator it may use",
      aria: `${first.title} asks which simulator it may use. ${CHAT_TEXT.openSimulator} to answer.`,
      open,
    };
  const line = `${asks.length} chats ask which simulator they may use`;
  return {
    line,
    where: null,
    short: line,
    head: `${asks.length} chats`,
    sub: "Ask which simulator they may use",
    pill: null,
    cardSub: "Ask which simulator they may use",
    aria: `${line}. ${CHAT_TEXT.openSimulator} to answer.`,
    open,
  };
}
