/**
 * The simulators AgentOS started on this Mac (${AGENT_OS_HOME}/sim/started.json,
 * 0600), so it shuts down only those: {"<UDID>": {"at": <ms>, "chat"?:
 * "<session>"}}. `chat` is the chat session that started it; none means the
 * owner did (a chat may stop only one it started itself). Anything
 * unreadable counts as empty: AgentOS then stops nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { UDID_RE } from "./protocol";

export type Started = Record<string, { at: number; chat?: string }>;

const CHAT_RE = /^[\w-]{1,100}$/;

const file = (dir: string) => path.join(dir, "started.json");

export function readStarted(dir: string): Started {
  try {
    const v = JSON.parse(fs.readFileSync(file(dir), "utf8"));
    const out: Started = {};
    if (!v || typeof v !== "object" || Array.isArray(v)) return out;
    for (const [udid, e] of Object.entries(v as Record<string, unknown>)) {
      if (!UDID_RE.test(udid)) continue;
      const { at, chat } = (e ?? {}) as { at?: unknown; chat?: unknown };
      if (typeof at === "number" && Number.isFinite(at))
        out[udid] =
          typeof chat === "string" && CHAT_RE.test(chat)
            ? { at, chat }
            : { at };
      if (Object.keys(out).length >= 50) break;
    }
    return out;
  } catch {
    return {};
  }
}

function write(dir: string, s: Started): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = file(dir);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, f);
}

/** `chat`: the chat session that started it; left out when the owner did */
export function markStarted(
  dir: string,
  udid: string,
  at: number,
  chat?: string
): void {
  if (!UDID_RE.test(udid)) return;
  const entry = chat && CHAT_RE.test(chat) ? { at, chat } : { at };
  write(dir, { ...readStarted(dir), [udid]: entry });
}

export function forgetStarted(dir: string, udid: string): void {
  const s = readStarted(dir);
  if (!(udid in s)) return;
  delete s[udid];
  write(dir, s);
}

export function wasStarted(dir: string, udid: string): boolean {
  return udid in readStarted(dir);
}

/**
 * AgentOS marks a device after `simctl boot` returns, so the time that boot
 * started is before the mark; a start this much after the mark is someone
 * else's. Small on purpose: when in doubt AgentOS leaves a simulator running
 */
export const BOOT_SLACK_MS = 5_000;
/** Right after a boot the listing may still say shut down for a moment */
const JUST_STARTED_MS = 15_000;

/**
 * started.json checked against what simctl says now. An entry stops counting
 * (and is removed) when its device was seen shut down after the boot AgentOS
 * asked for, when it was started again after that boot (simctl's
 * lastBootedAt, or the device's own start file where simctl doesn't say), or
 * when the device is gone: a simulator someone else boots later is never
 * taken for one AgentOS started. Where neither says when a device
 * started, an entry from before this server started (`since`) can't be
 * checked and is dropped too: AgentOS then leaves that simulator running
 * rather than risk shutting down someone else's. An empty listing (simctl
 * failed) changes nothing.
 */
export function ownStarted(
  dir: string,
  list: readonly {
    udid: string;
    state: string;
    bootedAt?: number;
  }[],
  now: number,
  since = 0
): Started {
  const s = readStarted(dir);
  if (list.length === 0) return s;
  let changed = false;
  for (const [udid, e] of Object.entries(s)) {
    const d = list.find((x) => x.udid === udid);
    const gone =
      !d ||
      (d.state === "shutdown" && now - e.at > JUST_STARTED_MS) ||
      (d.bootedAt !== undefined && d.bootedAt > e.at + BOOT_SLACK_MS) ||
      (d.bootedAt === undefined && d.state !== "shutdown" && e.at < since);
    if (gone) {
      delete s[udid];
      changed = true;
    }
  }
  if (changed) write(dir, s);
  return s;
}

/** ownStarted now, for this server (which started process.uptime() ago) */
export function ownStartedNow(
  dir: string,
  list: Parameters<typeof ownStarted>[1]
): Started {
  const now = Date.now();
  return ownStarted(dir, list, now, now - process.uptime() * 1000);
}
