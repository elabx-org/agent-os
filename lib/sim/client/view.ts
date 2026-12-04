/**
 * What the simulator panel shows, decided from what the page knows: the
 * Macs it can reach, what the chosen one says it can do, its simulators,
 * and the live socket. One plain heading and line for every state, naming
 * the Mac. Pure, so every state is tested without a browser.
 */
import {
  SIM_CLOSE,
  SIM_TEXT,
  type QualityView,
  type SimDevice,
  type SimDevicesView,
  type SimHere,
  type SimTarget,
  type SimTargetsView,
} from "../protocol";
import type { ConnSnapshot } from "./connection";
import { homeHint } from "./keys";

/** The page's own words (the machine's are in protocol.ts SIM_TEXT) */
export const PAGE_TEXT = {
  pausedByYou: (device: string) => `Paused. ${device} is still running.`,
  askShutDown: (device: string, mac: string) =>
    `Shut down ${device} on ${mac}? AgentOS didn't start it, and anything open in it closes.`,
  labsOff: {
    heading: "The iOS Simulator is off",
    line: "Turn on Linked machines and iOS Simulator in Settings, Labs.",
  },
  noMac: {
    heading: "No Mac is linked",
    line: "Link a Mac with Xcode in Settings, Machines to watch and touch its iOS Simulator here.",
  },
  notMac: (name: string) => ({
    heading: "The simulator runs on a Mac",
    line: `${name} isn't a Mac. Link a Mac with Xcode in Settings, Machines.`,
  }),
  offline: (mac: string) => ({
    heading: `${mac} is offline`,
    line: `The simulator is back when ${mac} is on and connected.`,
  }),
  older: (mac: string) => ({
    heading: `${mac} needs a newer AgentOS`,
    line: `Update AgentOS on ${mac} to use its simulator from here.`,
  }),
  /**
   * A linked Mac's own Settings, Machines: its simulator's settings live on
   * the server it is linked to, under its row there
   */
  settingsOnHub: (hub: string, mac = "this Mac") =>
    `Simulator settings for this Mac are on ${hub}: Settings, Machines, ${mac}.`,
  simOff: (mac: string) => ({
    heading: `${mac} hasn't heard that the simulator is on`,
    line: `Check that ${mac} shows as linked in Settings, Machines.`,
  }),
  noXcode: (mac: string) => ({
    heading: `The simulator needs Xcode on ${mac}`,
    line: "Install Xcode from the App Store and open it once. Then check again.",
  }),
  license: (mac: string) => ({
    heading: `Open Xcode once on ${mac}`,
    line: "Accept its license, then check again.",
  }),
  noDevices: (mac: string) => ({
    heading: `No simulators are installed on ${mac}`,
    line: `In Xcode on ${mac}, open Settings, Components and add an iOS simulator. Then check again.`,
  }),
  noneRunning: (mac: string) => ({
    heading: `No simulator is running on ${mac}`,
    line: "Start one to watch and touch it here.",
  }),
  notRunning: (device: string) => ({
    heading: `${device} isn't running`,
    line: "Start it to watch and touch it here.",
  }),
  starting: (device: string) => ({
    heading: `Starting ${device}`,
    line: "The first start can take half a minute.",
  }),
  unreachable: (mac: string) => ({
    heading: `Couldn't reach ${mac}`,
    line: "Check that it is on and linked, then try again.",
  }),
  notYou: {
    heading: "AgentOS needs to check it is you",
    line: "Only your own signed-in pages can watch the simulator.",
  },
  lost: (mac: string) => `Lost the connection to ${mac}`,
  connecting: "Connecting",
  reconnecting: "Reconnecting",
  slow: "Slow connection, picture lowered",
  slowOnly: "Slow connection",
  lowered: "Picture lowered after a slow connection",
  jpegNote: "This browser shows a lighter picture.",
} as const;

export type PanelAction =
  | "settings"
  | "labs"
  | "check"
  | "retry"
  | "reprove"
  | "start"
  | null;

export type PanelState =
  | { kind: "loading" }
  | {
      kind: "message";
      /** Which state, for tests and data attributes */
      id: string;
      heading: string;
      line: string;
      action: PanelAction;
      /** Its words show a spinner (starting, setting up) */
      busy?: boolean;
    }
  /** Nothing running: Start, with every device in its menu */
  | { kind: "start"; heading: string; line: string; note: string | null }
  /** The device is booted: the live picture */
  | { kind: "live" };

export interface RouteError {
  status: number;
  error?: string;
  text?: string;
}

export interface PanelInput {
  targets:
    | { status: "loading" }
    | { status: "error"; error: RouteError }
    | { status: "ok"; view: SimTargetsView };
  /** Linked machines that aren't Macs (for "The simulator runs on a Mac") */
  otherMachines: string[];
  target: SimTarget | null;
  here?:
    | { status: "loading" }
    | { status: "error"; error: RouteError }
    | { status: "ok"; view: SimHere };
  devices?:
    | { status: "loading" }
    | { status: "error"; error: RouteError }
    | { status: "ok"; view: SimDevicesView };
  device: SimDevice | null;
  /** Start was asked and the device isn't booted yet */
  starting: boolean;
  /** What ended the last picture (kept until the owner acts) */
  ended: { reason: string; text: string } | null;
  /** A refusal on Start ("most at once") */
  startNote: string | null;
}

const msg = (
  id: string,
  t: { heading: string; line: string },
  action: PanelAction,
  busy?: boolean
): PanelState => ({ kind: "message", id, ...t, action, busy });

function routeError(id: string, e: RouteError, mac: string): PanelState {
  if (e.status === 403 && e.error === "user_only")
    return msg(id + "-not-you", PAGE_TEXT.notYou, "reprove");
  if (e.status === 404 && e.error === "sim_off")
    return msg("sim-off", PAGE_TEXT.simOff(mac), "settings");
  return msg(id + "-unreachable", PAGE_TEXT.unreachable(mac), "retry");
}

/** The panel's state, from the outside in */
export function panelState(i: PanelInput): PanelState {
  if (i.targets.status === "loading") return { kind: "loading" };
  if (i.targets.status === "error") {
    const e = i.targets.error;
    if (e.status === 404) return msg("labs-off", PAGE_TEXT.labsOff, "labs");
    if (e.status === 403) return msg("not-you", PAGE_TEXT.notYou, "reprove");
    return msg(
      "targets-unreachable",
      PAGE_TEXT.unreachable("AgentOS"),
      "retry"
    );
  }
  const t = i.target;
  if (!t) {
    if (i.otherMachines.length > 0)
      return msg("not-mac", PAGE_TEXT.notMac(i.otherMachines[0]), "settings");
    return msg("no-mac", PAGE_TEXT.noMac, "settings");
  }
  const mac = t.name;
  if (t.state === "offline")
    return msg("offline", PAGE_TEXT.offline(mac), null);
  if (t.state === "older")
    return msg("older", PAGE_TEXT.older(mac), "settings");

  const here = i.here;
  if (!here || here.status === "loading") return { kind: "loading" };
  if (here.status === "error") return routeError("here", here.error, mac);
  const h = here.view;
  if (h.state === "no_xcode")
    return msg("no-xcode", PAGE_TEXT.noXcode(mac), "check");
  if (h.state === "license")
    return msg("license", PAGE_TEXT.license(mac), "check");

  const devices = i.devices;
  if (!devices || devices.status === "loading") return { kind: "loading" };
  if (devices.status === "error")
    return routeError("devices", devices.error, mac);
  if (devices.view.devices.length === 0)
    return msg("no-devices", PAGE_TEXT.noDevices(mac), "check");

  const d = i.device;
  if (d && (d.state === "booted" || d.state === "booting") && !i.ended) {
    if (d.state === "booting" || (i.starting && d.state !== "booted"))
      return msg("starting", PAGE_TEXT.starting(d.name), null, true);
    return { kind: "live" };
  }
  if (d && i.starting && !i.ended)
    return msg("starting", PAGE_TEXT.starting(d.name), null, true);
  if (i.ended)
    return {
      kind: "start",
      heading: i.ended.text,
      line: "",
      note: i.startNote,
    };
  // Another one runs: this one isn't, and the picker shows the others
  const others = devices.view.devices.some(
    (x) => x.state === "booted" || x.state === "booting"
  );
  const none =
    d && others ? PAGE_TEXT.notRunning(d.name) : PAGE_TEXT.noneRunning(mac);
  return {
    kind: "start",
    heading: none.heading,
    line: none.line,
    note: i.startNote,
  };
}

/** The device to show: the one asked for when it's listed, else a running one */
export function pickDevice(
  devices: readonly SimDevice[],
  wanted: string | null | undefined
): SimDevice | null {
  const hit = wanted ? devices.find((d) => d.udid === wanted) : undefined;
  if (hit) return hit;
  return (
    devices.find((d) => d.state === "booted") ??
    devices.find((d) => d.state === "booting") ??
    null
  );
}

/** The device Start offers first: the one asked for, else the first iPhone */
export function startChoice(
  devices: readonly SimDevice[],
  wanted: string | null | undefined
): SimDevice | null {
  return (
    (wanted ? devices.find((d) => d.udid === wanted) : undefined) ??
    devices.find((d) => /iPhone/.test(d.name)) ??
    devices[0] ??
    null
  );
}

/** Devices by runtime, newest runtime first, for the menus */
export function byRuntime(
  devices: readonly SimDevice[]
): { runtime: string; devices: SimDevice[] }[] {
  const groups = new Map<string, SimDevice[]>();
  for (const d of devices) {
    const list = groups.get(d.runtime) ?? [];
    list.push(d);
    groups.set(d.runtime, list);
  }
  return [...groups]
    .sort((a, b) => b[0].localeCompare(a[0], undefined, { numeric: true }))
    .map(([runtime, list]) => ({ runtime, devices: list }));
}

export type ChipTone = "ok" | "warn" | "q" | "run";

/** The chip beside the device: what the picture is now, in a word */
export function chipFor(
  c: Pick<ConnSnapshot, "status" | "state" | "showReconnecting"> | null
): { label: string; tone: ChipTone } {
  if (!c || c.status === "connecting")
    return { label: "Connecting", tone: "q" };
  if (c.status === "lost") return { label: "Offline", tone: "q" };
  if (c.status === "final") return { label: "Not live", tone: "q" };
  if (c.status === "paused") return { label: "Paused", tone: "q" };
  if (c.status === "reconnecting")
    return c.showReconnecting
      ? { label: "Reconnecting", tone: "warn" }
      : c.state?.live
        ? { label: "Live", tone: "ok" }
        : { label: "Connecting", tone: "q" };
  const s = c.state;
  if (!s) return { label: "Connecting", tone: "q" };
  if (s.mode === "starting") return { label: "Starting", tone: "run" };
  if (s.mode === "stills") return { label: "Still picture", tone: "warn" };
  return s.live
    ? { label: "Live", tone: "ok" }
    : { label: "Connecting", tone: "q" };
}

/**
 * "Sharp · 42 fps · 38 ms", the Home shortcut where there is a keyboard
 * (apart, so it can wrap), and what happened in words: slow (amber) only
 * while it is slow, "lowered" only when Auto stepped down for it
 */
export function qualityLine(
  q: QualityView | null,
  opts: { keyboard: boolean; mac: boolean; home: boolean }
): { text: string; hint: string; slow: boolean; note: string | null } {
  const hint = opts.keyboard && opts.home ? homeHint(opts.mac) : "";
  if (!q)
    return { text: PAGE_TEXT.connecting, hint: "", slow: false, note: null };
  const text =
    q.mode === "stills"
      ? "Stills · one every 2 seconds"
      : `${q.label} · ${q.fps} fps · ${q.latencyMs} ms`;
  const note = q.slow
    ? q.lowered
      ? PAGE_TEXT.slow
      : PAGE_TEXT.slowOnly
    : q.lowered
      ? PAGE_TEXT.lowered
      : null;
  return { text, hint, slow: q.slow, note };
}

/** The words when the socket stopped for good (4403, 4404, 4409, 4410) */
export function finalText(
  c: Pick<ConnSnapshot, "closeCode" | "ended" | "error">,
  device: string,
  mac: string
): string {
  if (c.ended) return c.ended.text;
  if (c.error) return c.error.text;
  switch (c.closeCode) {
    case SIM_CLOSE.gone:
      return SIM_TEXT.notBooted(device, mac);
    case SIM_CLOSE.full:
      return SIM_TEXT.tooManyViewers;
    case SIM_CLOSE.forbidden:
      return PAGE_TEXT.notYou.line;
    default:
      return PAGE_TEXT.lost(mac);
  }
}

/** The bar's words when nothing can be touched (stills with this Xcode) */
export function lookOnly(
  s: { input: { touch: boolean }; notice?: { code: string } | null } | null
): boolean {
  // Busy says why itself: Xcode isn't the reason then
  return !!s && !s.input.touch && s.notice?.code !== "busy";
}

/** How a page says where it is to the machine */
export function clientKind(i: {
  mac: boolean;
  mode: string;
}): "phone" | "duo" | "desktop" | "mac" {
  if (i.mac) return "mac";
  if (i.mode === "phone") return "phone";
  if (
    i.mode === "duo-closed" ||
    i.mode === "duo-open" ||
    i.mode === "book" ||
    i.mode === "tabletop"
  )
    return "duo";
  return "desktop";
}

/** navigator.connection as the machine's first quality step */
export function netKind(
  c:
    | {
        type?: string;
        effectiveType?: string;
      }
    | null
    | undefined
): "wifi" | "cellular" | "slow" | "unknown" {
  if (!c) return "unknown";
  if (c.effectiveType && /^(slow-2g|2g|3g)$/.test(c.effectiveType))
    return "slow";
  if (c.type === "cellular") return "cellular";
  if (c.type === "wifi" || c.type === "ethernet") return "wifi";
  return "unknown";
}

/** "1 of 2 running" */
export function runningLine(booted: number, most: number): string {
  return `${booted} of ${most} running`;
}

/** "checked 2 min ago" */
export function checkedAgo(at: number | null, now: number): string {
  if (at === null) return "not checked yet";
  const min = Math.floor((now - at) / 60000);
  if (min < 1) return "checked just now";
  if (min < 60) return `checked ${min} min ago`;
  const h = Math.floor(min / 60);
  return `checked ${h} hour${h === 1 ? "" : "s"} ago`;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** When a line of Recent use happened: "13:40", or "2 Dec, 22:01" before today */
export function usageWhen(at: number, now: number): string {
  const d = new Date(at);
  const n = new Date(now);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const today =
    d.getFullYear() === n.getFullYear() &&
    d.getMonth() === n.getMonth() &&
    d.getDate() === n.getDate();
  return today ? time : `${d.getDate()} ${MONTHS[d.getMonth()]}, ${time}`;
}
