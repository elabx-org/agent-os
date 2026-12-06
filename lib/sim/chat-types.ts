/**
 * What a chat may do with a Mac's simulator, as data: the ops, the shape of
 * a call and its answers, the refusal codes, the limits a chat can't raise,
 * and the owner's sign. Shared by the hub route (app/api/sim/chat), the
 * Mac's inbox route (app/api/link/inbox/sim/[op]), the agent-os MCP tools
 * and the owner's page. Pure: no Node, no React.
 */

export const SIM_CHAT_V = 1;

export const CHAT_POSES = ["closed", "book", "open"] as const;
export type ChatPose = (typeof CHAT_POSES)[number];

export const CHAT_OPS = [
  "list",
  "start",
  "stop",
  "screenshot",
  "tap",
  "swipe",
  "button",
  "type",
  "install",
  "open",
  "pose",
  "rotate",
] as const;
export type ChatOp = (typeof CHAT_OPS)[number];

/** The chat calling, as the hub knows it (never as the chat says it) */
export interface ChatWho {
  /** The session's id on the hub, ^[\w-]{1,100}$ */
  session: string;
  /** Its name, cleaned and at most 60 characters */
  title: string;
}

/** The hub route's body and the Mac inbox's body (less `machine`) */
export interface ChatArgs {
  /** A UDID or a name, at most 120 characters */
  device?: string;
  /** Points, finite, 0..10000, rounded to one decimal */
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  /** A swipe's length: 50..2000 ms, 300 when left out */
  durationMs?: number;
  button?: "home" | "lock";
  /** A foldable's pose: only on a device with two screens */
  pose?: ChatPose;
  /** A quarter turn of the device, the way the owner's rotate buttons turn it */
  direction?: "left" | "right";
  /** 1..CHAT_TEXT_MAX characters, US layout */
  text?: string;
  bundleId?: string;
  /** A command run's id (cmd_…): the hub route only */
  run?: string;
  /** Which kept .app, when the run kept several: the hub route only */
  app?: string;
  /** Hub to Mac only: the kept item the hub checked */
  install?: { run: string; n: number; sha256: string; path: string };
}

export const CHAT_CODES = [
  "no_sim",
  "sim_off",
  "agents_off",
  "chats_off",
  "commands_off",
  "no_device",
  "several",
  "not_running",
  "most",
  "not_ours",
  "owner_watching",
  "owner_hold",
  "owner_driving",
  "other_chat",
  "one_device",
  "unwatched",
  "rate",
  "shots_rate",
  "installs_rate",
  "starts_rate",
  "too_long",
  "unmappable",
  "off_screen",
  "no_touch",
  "getting_ready",
  "taken_over",
  "busy",
  "no_run",
  "kept_pending",
  "kept_gone",
  "no_app",
  "which_app",
  "install_failed",
  "bad_bundle",
  "not_installed",
  "open_failed",
  "shot_failed",
  "bad_request",
  "start_failed",
  "stop_failed",
  "no_button",
  "no_pose",
  "no_pose_here",
  "no_rotate_here",
  "rotate_failed",
] as const;
export type ChatCode = (typeof CHAT_CODES)[number];

export interface ChatRefusalParams {
  /** 1..3600 */
  retryS?: number;
  /** At most 120 characters */
  device?: string;
  /** 1..3 */
  most?: number;
  /** 1..60 */
  minutes?: number;
  /** At most 5, each at most 60 characters */
  apps?: string[];
  points?: { w: number; h: number };
  /** At most 300 characters; install_failed and open_failed only */
  details?: string;
}

export interface ChatRefusalWire {
  code: ChatCode;
  params?: ChatRefusalParams;
}

export interface ChatDeviceRef {
  udid: string;
  name: string;
}

export interface ChatListDevice {
  udid: string;
  name: string;
  system: string;
  running: boolean;
  startedByAgentOS: boolean;
  ownerWatching: boolean;
  usedBy: "this chat" | "another chat" | null;
  /** Never started (simctl's own record): sent only when true */
  neverUsed?: boolean;
}

export interface ChatListAnswer {
  most: number;
  running: number;
  simulators: ChatListDevice[];
}

export interface ChatDoneAnswer {
  ok: true;
  device: ChatDeviceRef;
  state?: "starting" | "running" | "shutdown";
  app?: { bundleId: string; name: string };
  keepMinutes?: number;
  /** After a pose or rotate: the screen's size now, upright, in points */
  points?: { w: number; h: number };
}

/**
 * A screenshot comes back from the Mac as the picture's bytes (image/png or
 * image/jpeg) with these headers
 */
export const SHOT_HEADERS = {
  w: "x-agentos-sim-w",
  h: "x-agentos-sim-h",
  unit: "x-agentos-sim-unit",
  scale: "x-agentos-sim-scale",
  udid: "x-agentos-sim-udid",
  name: "x-agentos-sim-name",
} as const;

export type ShotUnit = "points" | "pixels";

/** One chat using a simulator now, for the owner's sign (POST /api/sim/chats) */
export interface SimChatUse {
  session: string;
  title: string;
  machineId: string;
  machineName: string;
  /** The device's UDID */
  device: string;
  deviceName: string;
  since: number;
  last: number;
}

export interface SimChatsView {
  v: 1;
  /** Newest first, at most 10 */
  uses: SimChatUse[];
  /**
   * How many Macs the owner let chats use, on this hub's side: 0 means no
   * chat can use one, so the page stops asking (absent from older hubs)
   */
  allowedMacs?: number;
  /** Chats waiting for the owner to say which simulator they may use */
  asks?: { session: string; title: string; machineId: string }[];
}

// ---------- which simulator a chat may use: the owner's answer ----------

/**
 * A chat asked to use a simulator on a Mac and the owner hasn't said which
 * one yet (POST /api/sim/asks, op "list"). Only the owner's page sees it
 */
export interface SimChatAsk {
  id: string;
  session: string;
  title: string;
  machineId: string;
  machineName: string;
  /** What it wants, in words: "tap and take screenshots" */
  want: string;
  /** The simulator it named, if it named one (never chosen by it) */
  named?: string;
  at: number;
}

/** What the owner let one chat use on one Mac */
export interface SimChatGrant {
  session: string;
  title: string;
  machineId: string;
  machineName: string;
  kind: "temp" | "device";
  /** null while a temporary one is being made */
  udid: string | null;
  deviceName: string;
  /** A temporary one's device type ("iPhone Duo") */
  deviceType?: string;
  state: "making" | "active" | "ending";
  since: number;
  last: number;
}

export interface SimAsksView {
  v: 1;
  asks: SimChatAsk[];
  grants: SimChatGrant[];
}

/** "Not now": the chat may ask again only after this */
export const ASK_NOT_NOW_MS = 10 * 60_000;
/** An ask nobody answered is dropped after this (the chat may ask again) */
export const ASK_TTL_MS = 60 * 60_000;
/** A temporary simulator nobody used for this long is deleted */
export const TEMP_IDLE_MS = 30 * 60_000;
/** Asks held at most, across chats */
export const ASKS_MAX = 50;
/** A device type's name, as the owner picks it for a temporary simulator */
export const DEVICE_TYPE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ().,-]{0,59}$/;

/** The Mac's "here" answer, the switch's part (SimHere.chats) */
export interface SimChatsHere {
  on: boolean;
  /** Commands are allowed for this Mac too, so a chat may install */
  installs: boolean;
}

// ---------- limits a chat can't raise ----------

export const CHAT_TEXT_MAX = 200;
export const CHAT_CHARS_PER_MIN = 600;
export const CHAT_ACTIONS_PER_S = 4;
export const CHAT_ACTIONS_PER_MIN = 90;
export const CHAT_SHOTS_PER_MIN = 12;
export const CHAT_SHOT_MAX = 2 * 1024 * 1024;
/** Under 5 MB once base64 (the most a model takes in one picture) */
export const CHAT_SHOT_FULL_MAX = Math.floor(3.5 * 1024 * 1024);
export const CHAT_INSTALLS_PER_HOUR = 6;
export const CHAT_STARTS_PER_HOUR = 10;
/** Holding the screen with nobody watching, at most */
export const CHAT_UNWATCHED_MAX_MS = 10 * 60_000;
/** ...then blocked until the owner watches, or this long */
export const CHAT_UNWATCHED_RESET_MS = 60 * 60_000;
/** A chat's first action waits this long for the live picture to start */
export const CHAT_READY_WAIT_MS = 8_000;
/**
 * After a pose or rotate, the most a chat's call waits for the lit screen
 * or its turn to change (the owner's page sees it within a screen check)
 */
export const CHAT_TURN_SETTLE_MS = 3_000;
export const CHAT_SWIPE_MS_DEFAULT = 300;
export const CHAT_SWIPE_MS_MIN = 50;
export const CHAT_SWIPE_MS_MAX = 2000;
export const CHAT_POINT_MAX = 10_000;
export const CHAT_DEVICE_MAX = 120;
/** Calls a second (and burst, and the most queued before a flood) per chat on the hub */
export const HUB_CHAT_RATE = { rate: 8, burst: 16, flood: 60 } as const;
export const HUB_CHAT_INFLIGHT = 2;
/** How often the owner's page asks for the sign */
export const SIGN_POLL_MS = 10_000;
export const SIGN_USES_MAX = 10;

export const BUNDLE_ID_MAX = 155;
/** com.example.App: no leading "-", no empty part, no spaces or shell pieces */
export const BUNDLE_ID_RE =
  /^[A-Za-z0-9][A-Za-z0-9-]{0,62}(\.[A-Za-z0-9-]{1,63}){1,20}$/;
/** A kept folder that is an app bundle */
export const APP_PATH_RE = /(^|\/)[A-Za-z0-9 ._()+,@-]{1,120}\.app$/;

export const isBundleId = (v: unknown): v is string =>
  typeof v === "string" && v.length <= BUNDLE_ID_MAX && BUNDLE_ID_RE.test(v);

export const CHAT_SESSION_RE = /^[\w-]{1,100}$/;

/** The HTTP status a refusal goes back with, on the Mac and on the hub */
export function chatStatus(code: ChatCode): number {
  switch (code) {
    case "chats_off":
    case "agents_off":
    case "commands_off":
      return 403;
    case "no_sim":
    case "sim_off":
    case "no_device":
    case "no_run":
      return 404;
    case "owner_hold":
    case "owner_driving":
    case "taken_over":
    case "rate":
    case "shots_rate":
    case "installs_rate":
    case "starts_rate":
    case "unwatched":
    case "busy":
      return 429;
    case "bad_request":
    case "too_long":
    case "unmappable":
    case "off_screen":
    case "bad_bundle":
      return 400;
    case "install_failed":
    case "open_failed":
    case "shot_failed":
    case "start_failed":
    case "stop_failed":
    case "rotate_failed":
      return 502;
    default:
      return 409;
  }
}
