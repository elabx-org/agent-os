/**
 * The owner's words for chats using the simulator (step 4): the switch in
 * Settings, its confirm and toasts, the sentence under the Mac's row, the
 * driver bar's button, and the sign outside the panel. Pure, so every state
 * is tested without a browser. Chat titles and device names are drawn as
 * text by React, never as HTML.
 */
import type { SimChatUse, SimChatsHere } from "../chat-types";
import type { DriverView } from "../protocol";

export const CHAT_TEXT = {
  switchTitle: "Let chats use the simulator",
  switchOff: "Off: chats can't use the simulator through AgentOS.",
  switchOn: (hub: string, mac: string) =>
    `On: chats on ${hub} can use simulators on ${mac}. You always win the screen.`,
  confirmTitle: (mac: string) => `Let chats use the simulator on ${mac}?`,
  confirmMessage: (hub: string, mac: string) =>
    `Any chat on ${hub} will be able to list, start and stop simulators AgentOS started on ${mac}, take screenshots, tap, swipe, type, press Home or Lock, and open apps. Installing an app also needs commands allowed for ${mac}, and only an app that the same chat's own run built there. When you touch the simulator, the chat stops at once and waits. Chats can't see the screen while you use it. Every use is listed under Recent use. You can turn this off at any time.`,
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
    `Chats on ${hub} can start and stop simulators AgentOS started on ${mac}, take screenshots, tap, swipe, type, press Home or Lock, and open apps. ${
      installs
        ? `They can also install an app their own run built on ${mac}.`
        : `Installing apps also needs commands allowed for ${mac}.`
    } Touch the simulator or press Take over and the chat stops at once; chats can't see the screen while you use it. Every use is listed under Recent use.`,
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
  sentence: string;
}

export function chatSwitchView(
  chats: SimChatsHere | undefined,
  hub: string,
  mac: string,
  agents: boolean
): ChatSwitchView {
  if (!chats)
    return {
      older: true,
      on: false,
      detail: CHAT_TEXT.switchOff,
      note: CHAT_TEXT.older(mac, hub),
      sentence: CHAT_TEXT.ownerOnly(mac),
    };
  if (!chats.on)
    return {
      older: false,
      on: false,
      detail: CHAT_TEXT.switchOff,
      note: null,
      sentence: CHAT_TEXT.ownerOnly(mac),
    };
  return {
    older: false,
    on: true,
    detail: CHAT_TEXT.switchOn(hub, mac),
    note: agents ? null : CHAT_TEXT.needsAgents,
    sentence: CHAT_TEXT.chatsOn(hub, mac, chats.installs),
  };
}

/**
 * The driver bar's words split for drawing: the strong part, the muted
 * rest ("You are driving" · "Toolbar fix waits"), and its button. A label
 * from an older Mac has no act and is drawn as before
 */
export function driverParts(
  driver: DriverView | null,
  lookOnlyLabel: string | null
): {
  strong: string;
  rest: string | null;
  action: { act: "take" | "give"; label: string } | null;
} {
  if (lookOnlyLabel !== null)
    return { strong: lookOnlyLabel, rest: null, action: null };
  const label = driver?.label ?? "No one is driving";
  const hint = driver?.hint ?? null;
  if (driver?.act === "give") {
    const at = label.indexOf(" · ");
    return {
      strong: at > 0 ? label.slice(0, at) : label,
      rest: at > 0 ? label.slice(at + 3) || null : hint,
      action: { act: "give", label: CHAT_TEXT.handBack },
    };
  }
  return {
    strong: label,
    rest: hint,
    action:
      driver?.act === "take"
        ? { act: "take", label: CHAT_TEXT.takeOver }
        : null,
  };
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
export function signWords(uses: readonly SimChatUse[]): {
  /** "Toolbar fix is using iPhone Air", or "2 chats are using simulators" */
  line: string;
  /** " on Mac Studio" (muted), when there is one use */
  where: string | null;
  /** The title bar's short form: "Toolbar fix on iPhone Air" */
  short: string;
  /** Two lines for a narrow sidebar: "Toolbar fix" over "Using iPhone Air on Mac Studio" */
  head: string;
  sub: string;
  /** The spoken name of the sign */
  aria: string;
  /** Which one a click opens: the newest */
  open: SimChatUse;
} | null {
  const first = uses[0];
  if (!first) return null;
  if (uses.length === 1)
    return {
      line: `${first.title} is using ${first.deviceName}`,
      where: ` on ${first.machineName}`,
      short: `${first.title} on ${first.deviceName}`,
      head: first.title,
      sub: `Using ${first.deviceName} on ${first.machineName}`,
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
    aria: `${line}. ${first.title} is using ${first.deviceName} on ${first.machineName}. ${CHAT_TEXT.openSimulator}`,
    open: first,
  };
}
