/**
 * What the owner (and, from step 4, a chat) did with the simulator on this
 * Mac, for "Recent use" in Settings: ${AGENT_OS_HOME}/sim/usage.jsonl
 * (0600). One line per group of actions; typed text is never stored, only
 * how many characters. The file is trimmed past 1 MB to the last 30 days
 * and then the newest 750 KB.
 */
import fs from "node:fs";
import path from "node:path";
import type { SimClient, SimUsageView } from "./protocol";

export type UsageKind =
  | "open"
  | "watch"
  | "start"
  | "stop"
  | "tap"
  | "swipe"
  | "type"
  | "key"
  | "button"
  | "screenshot"
  /** A chat installed an app (run: the command run it came from) */
  | "install"
  /** A chat opened an app */
  | "launch"
  /** How long a chat held the screen (seconds), when its use ended */
  | "hold";

/** The chat on a chat's line: its hub session, name and the hub's name */
export interface UsageChat {
  session: string;
  title: string;
  hub: string;
}

export interface UsageLine {
  at: number;
  /** UDID */
  device: string;
  /** The device's name, for the words */
  name: string;
  who: "owner" | "chat";
  client: SimClient | null;
  via: "link" | "local";
  kind: UsageKind;
  n: number;
  chars?: number;
  seconds?: number;
  quality?: string;
  chat?: UsageChat;
  /** The command run an installed app came from (cmd_…) */
  run?: string;
  /** The app's name (≤60) */
  app?: string;
  bundle?: string;
  /** A "hold" line: why the chat's use ended, when it wasn't simply done */
  why?: "unwatched" | "off";
  /**
   * A pipeline run's own temporary simulator (lib/sim/run-sims.ts): the
   * run in words ("Build and check #4"). Its lines read as one group
   */
  pipeline?: string;
}

export const USAGE_MAX_BYTES = 1024 * 1024;
export const USAGE_KEEP_BYTES = 750 * 1024;
export const USAGE_KEEP_MS = 30 * 24 * 3600_000;

const file = (dir: string) => path.join(dir, "usage.jsonl");

/** Pure: the lines to keep when the file is trimmed */
export function trimLines(lines: string[], now: number): string[] {
  const fresh = lines.filter((l) => {
    try {
      const at = (JSON.parse(l) as { at?: unknown }).at;
      return typeof at === "number" && now - at < USAGE_KEEP_MS;
    } catch {
      return false;
    }
  });
  const out: string[] = [];
  let bytes = 0;
  for (let i = fresh.length - 1; i >= 0; i--) {
    bytes += Buffer.byteLength(fresh[i]) + 1;
    if (bytes > USAGE_KEEP_BYTES) break;
    out.unshift(fresh[i]);
  }
  return out;
}

export function appendUsage(dir: string, line: UsageLine): void {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const f = file(dir);
    fs.appendFileSync(f, JSON.stringify(line) + "\n", { mode: 0o600 });
    const size = fs.statSync(f).size;
    if (size > USAGE_MAX_BYTES) {
      const kept = trimLines(
        fs.readFileSync(f, "utf8").split("\n").filter(Boolean),
        line.at
      );
      const tmp = `${f}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, kept.map((l) => l + "\n").join(""), {
        mode: 0o600,
      });
      fs.renameSync(tmp, f);
    }
  } catch (error) {
    console.error(
      "[sim] couldn't write the usage log:",
      (error as Error).message
    );
  }
}

export function readUsage(dir: string, limit = 200): UsageLine[] {
  let text = "";
  try {
    const f = file(dir);
    const size = fs.statSync(f).size;
    const fd = fs.openSync(f, "r");
    try {
      const want = Math.min(size, 256 * 1024);
      const buf = Buffer.alloc(want);
      fs.readSync(fd, buf, 0, want, size - want);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const out: UsageLine[] = [];
  for (const l of text.split("\n")) {
    try {
      const v = JSON.parse(l) as UsageLine;
      if (v && typeof v.at === "number" && typeof v.kind === "string")
        out.push(v);
    } catch {
      // a cut first line or a bad one
    }
  }
  return out.slice(-limit);
}

const FROM: Record<SimClient, string> = {
  phone: "from the phone",
  duo: "from the iPhone Duo",
  desktop: "from a browser",
  mac: "in the Mac app",
};

const NOUN: Partial<Record<UsageKind, [string, string]>> = {
  tap: ["tap", "taps"],
  swipe: ["swipe", "swipes"],
  key: ["key", "keys"],
  button: ["button press", "button presses"],
  screenshot: ["screenshot", "screenshots"],
};

const count = (n: number, [one, many]: [string, string]) =>
  `${n} ${n === 1 ? one : many}`;

const CHAT_GROUP_MS = 10 * 60_000;

interface ChatGroup {
  session: string;
  title: string;
  at: number;
  oldest: number;
  /** Newest first, as read */
  events: UsageLine[];
}

/**
 * One chat's use in plain words: "Toolbar fix: started iPhone Air,
 * installed FeatherBuilder from run cmd_1a2b3c4d5e6f, 14 taps,
 * 3 screenshots, 2 min"
 */
export function chatUseText(g: Pick<ChatGroup, "title" | "events">): string {
  const lines = [...g.events].reverse();
  const parts: string[] = [];
  const once = (p: string) => {
    if (!parts.includes(p)) parts.push(p);
  };
  for (const l of lines) if (l.kind === "start") once(`started ${l.name}`);
  for (const l of lines)
    if (l.kind === "install")
      once(`installed ${l.app || l.bundle || "an app"} from run ${l.run}`);
  // An app opened by its bundle id is named as the chat's install named it
  const installedAs = (bundle?: string) =>
    bundle
      ? lines.find((i) => i.kind === "install" && i.bundle === bundle && i.app)
          ?.app
      : undefined;
  for (const l of lines)
    if (l.kind === "launch")
      once(`opened ${l.app || installedAs(l.bundle) || l.bundle || "an app"}`);
  for (const l of lines) if (l.kind === "stop") once(`stopped ${l.name}`);
  const sum = (kind: UsageKind) =>
    lines.filter((l) => l.kind === kind).reduce((a, l) => a + l.n, 0);
  const taps = sum("tap");
  if (taps) parts.push(count(taps, NOUN.tap!));
  const swipes = sum("swipe");
  if (swipes) parts.push(count(swipes, NOUN.swipe!));
  const chars = lines
    .filter((l) => l.kind === "type")
    .reduce((a, l) => a + (l.chars ?? 0), 0);
  if (sum("type"))
    parts.push(`${chars} character${chars === 1 ? "" : "s"} typed`);
  const buttons = sum("button");
  if (buttons) parts.push(count(buttons, NOUN.button!));
  const shots = sum("screenshot");
  if (shots) parts.push(count(shots, NOUN.screenshot!));
  const held = lines
    .filter((l) => l.kind === "hold")
    .reduce((a, l) => a + (l.seconds ?? 0), 0);
  if (held) parts.push(`${Math.max(1, Math.round(held / 60))} min`);
  // How it ended: only the last hold says, an earlier stop was taken up again
  const last = lines.filter((l) => l.kind === "hold").pop();
  if (last?.why === "unwatched")
    parts.push("stopped after 10 minutes with nobody watching");
  else if (last?.why === "off")
    parts.push("stopped when chats were turned off");
  return `${g.title}: ${parts.length ? parts.join(", ") : "used the simulator"}`;
}

/** Pure: the newest groups first, as Settings shows them (the page adds the time) */
export function usageViews(lines: UsageLine[], limit = 5): SimUsageView[] {
  const views: SimUsageView[] = [];
  let chat: ChatGroup | null = null;
  const flushChat = () => {
    if (chat) views.push({ text: chatUseText(chat), at: chat.at });
    chat = null;
  };
  let group: {
    at: number;
    counts: Map<UsageKind, number>;
    chars: number;
  } | null = null;
  const flush = () => {
    if (!group) return;
    const parts: string[] = [];
    for (const kind of [
      "tap",
      "swipe",
      "type",
      "key",
      "button",
      "screenshot",
    ] as const) {
      const n = group.counts.get(kind) ?? 0;
      if (!n) continue;
      if (kind === "type")
        parts.push(
          `${group.chars} character${group.chars === 1 ? "" : "s"} typed`
        );
      else parts.push(count(n, NOUN[kind]!));
    }
    if (parts.length) views.push({ text: parts.join(", "), at: group.at });
    group = null;
  };
  for (let i = lines.length - 1; i >= 0 && views.length < limit; i--) {
    const l = lines[i];
    // A chat's lines, and a pipeline run's: one view per run of use
    if (l.who === "chat" || l.pipeline) {
      const session = l.pipeline
        ? `pipeline:${l.pipeline}`
        : (l.chat?.session ?? "");
      const g = chat as ChatGroup | null;
      if (g && (g.session !== session || g.oldest - l.at > CHAT_GROUP_MS))
        flushChat();
      if (!chat) {
        flush();
        if (views.length >= limit) break;
        chat = {
          session,
          title: l.pipeline
            ? `Pipeline ${l.pipeline}`
            : l.chat?.title || "A chat",
          at: l.at,
          oldest: l.at,
          events: [],
        };
      }
      const cur = chat as ChatGroup;
      cur.events.push(l);
      cur.oldest = l.at;
      continue;
    }
    flushChat();
    if (views.length >= limit) break;
    if (
      l.kind === "watch" ||
      l.kind === "start" ||
      l.kind === "stop" ||
      l.kind === "open"
    ) {
      flush();
      if (l.kind === "watch") {
        const mins = Math.max(1, Math.round((l.seconds ?? 0) / 60));
        const parts = [
          `You, ${l.client ? FROM[l.client] : "from a page"}`,
          `${mins} min`,
          ...(l.quality ? [l.quality] : []),
        ];
        views.push({ text: parts.join(" · "), at: l.at });
      } else if (l.kind === "start") {
        views.push({ text: `Started ${l.name}`, at: l.at });
      } else if (l.kind === "stop") {
        views.push({ text: `Stopped ${l.name}`, at: l.at });
      }
      continue;
    }
    if (group && group.at - l.at > 10 * 60_000) flush();
    group ??= { at: l.at, counts: new Map(), chars: 0 };
    group.counts.set(l.kind, (group.counts.get(l.kind) ?? 0) + l.n);
    group.chars += l.chars ?? 0;
  }
  if (views.length < limit) flushChat();
  if (views.length < limit) flush();
  return views.slice(0, limit);
}

/**
 * One viewer's taps, swipes, keys, typing and buttons, counted and written
 * as one line per kind every minute and when the viewer closes
 */
export class UsageCounter {
  private counts = new Map<UsageKind, { n: number; chars: number }>();
  constructor(
    private readonly write: (line: UsageLine) => void,
    private readonly base: Pick<
      UsageLine,
      "device" | "name" | "client" | "via"
    > &
      Partial<Pick<UsageLine, "who" | "chat">>
  ) {}

  add(kind: UsageKind, n = 1, chars = 0): void {
    const c = this.counts.get(kind) ?? { n: 0, chars: 0 };
    c.n += n;
    c.chars += chars;
    this.counts.set(kind, c);
  }

  setClient(client: SimClient): void {
    this.base.client = client;
  }

  flush(at: number): void {
    for (const [kind, c] of this.counts) {
      if (!c.n) continue;
      this.write({
        at,
        ...this.base,
        who: this.base.who ?? "owner",
        kind,
        n: c.n,
        ...(kind === "type" ? { chars: c.chars } : {}),
      });
    }
    this.counts.clear();
  }
}
