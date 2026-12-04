/**
 * A chat's call on the Mac that owns the simulator (POST
 * /api/link/inbox/sim/<op>, the hub's own call only). The route has checked
 * the hub's word, "Let sessions on this server use it" and "Let chats use
 * the simulator"; here: which device, one device per chat, the limits a
 * chat can't raise, and then the op itself, through the same sessions,
 * driving lock and start and stop rules the owner's page uses. Server only.
 */
import { hubAgents, hubCommands } from "../link/machine";
import { freeBytes } from "../backup/store";
import { jobRow } from "../jobs/store";
import { keptDir, keptRoot, readManifest } from "../commands/kept-store";
import { CHAT_IDLE_MS } from "./drive";
import { chatsOn } from "./chat-switch";
import { ChatLimiter, UnwatchedBudget, cleanName } from "./chat-rules";
import {
  installKept,
  INSTALL_MIN_FREE,
  type InstallDeps,
} from "./chat-install";
import {
  CHAT_SWIPE_MS_DEFAULT,
  chatStatus,
  type ChatArgs,
  type ChatCode,
  type ChatDoneAnswer,
  type ChatListAnswer,
  type ChatOp,
  type ChatRefusalParams,
  type ChatWho,
  type ShotUnit,
} from "./chat-types";
import { startDevice } from "./device-ops";
import { hubSimWord, simSettingsHere } from "./gate";
import { simHome } from "./platform";
import { UDID_RE } from "./protocol";
import {
  chatUsing,
  existingSession,
  sessionFor,
  stopDevice,
  thisMacName,
  watching,
} from "./sessions";
import {
  forgetDeviceList,
  listDevices,
  simctl,
  type ListedDevice,
} from "./simctl";
import { ownStartedNow } from "./started";
import { appendUsage } from "./usage";
import type { ChatCaller } from "./session";

export type ChatMacAnswer =
  | { status: number; json: unknown }
  | {
      status: 200;
      shot: {
        data: Uint8Array;
        mime: "image/png" | "image/jpeg";
        width: number;
        height: number;
        unit: ShotUnit;
        scale: number;
        udid: string;
        name: string;
      };
    };

interface Registry {
  /** One chat's limits on this Mac */
  limiters: Map<string, ChatLimiter>;
  /** One chat's unwatched time on this Mac, all its devices together */
  budgets: Map<string, UnwatchedBudget>;
  /** The device each chat used last, and when */
  lastDevice: Map<string, { udid: string; name: string; at: number }>;
  /** A chat's call in flight: one at a time, so two can't race the checks */
  busy: Set<string>;
  /** Starts one after another: Most at once is checked and booted as one step */
  starting: Promise<unknown>;
}

const shared = globalThis as typeof globalThis & {
  __agentosSimChatMac?: Registry;
};

function registry(): Registry {
  shared.__agentosSimChatMac ??= {
    limiters: new Map(),
    budgets: new Map(),
    lastDevice: new Map(),
    busy: new Set(),
    starting: Promise.resolve(),
  };
  return shared.__agentosSimChatMac;
}

/** Forgets what is old, so the maps never grow without end */
function prune(now: number): void {
  const r = registry();
  if (r.limiters.size > 200)
    for (const [k, l] of r.limiters)
      if (now - l.lastAt > 2 * 3600_000) r.limiters.delete(k);
  if (r.lastDevice.size > 200)
    for (const [k, d] of r.lastDevice)
      if (now - d.at > CHAT_IDLE_MS) r.lastDevice.delete(k);
  // Only budgets that hold nothing: one with time used or a block stays
  // until its own hour is over, however many other chats come
  if (r.budgets.size > 100)
    for (const [k, b] of r.budgets) if (b.forgettable(now)) r.budgets.delete(k);
}

/**
 * A fresh enough device list for a chat's call: one simctl run a second at
 * most, however many chats call (a start or stop forgets it at once)
 */
const CHAT_LIST_MAX_AGE_MS = 1000;

function limiterFor(session: string): ChatLimiter {
  const r = registry();
  let l = r.limiters.get(session);
  if (!l) {
    l = new ChatLimiter();
    r.limiters.set(session, l);
  }
  return l;
}

function budgetFor(session: string): UnwatchedBudget {
  const r = registry();
  const k = session;
  let b = r.budgets.get(k);
  if (!b) {
    b = new UnwatchedBudget();
    r.budgets.set(k, b);
  }
  return b;
}

const refuse = (code: ChatCode, params?: ChatRefusalParams): ChatMacAnswer => ({
  status: chatStatus(code),
  json: params ? { code, params } : { code },
});

const done = (a: Omit<ChatDoneAnswer, "ok">): ChatMacAnswer => ({
  status: 200,
  json: { ok: true, ...a } satisfies ChatDoneAnswer,
});

/** A device by its UDID, or by its name (a running one first) */
export function findDevice(
  list: ListedDevice[],
  wanted: string
): { device: ListedDevice } | { code: "no_device" | "several" } {
  if (UDID_RE.test(wanted)) {
    const d = list.find((x) => x.udid === wanted);
    return d ? { device: d } : { code: "no_device" };
  }
  const w = wanted.trim().toLowerCase();
  const named = list.filter((d) => d.name.toLowerCase() === w);
  if (named.length === 0) return { code: "no_device" };
  if (named.length === 1) return { device: named[0] };
  const running = named.filter(
    (d) => d.state === "booted" || d.state === "booting"
  );
  return running.length === 1 ? { device: running[0] } : { code: "several" };
}

const isRunning = (d: ListedDevice) => d.state === "booted";

function installDeps(): InstallDeps {
  return {
    commandsAllowed: () => hubCommands() && hubAgents() === true,
    runRow: (id) => {
      const row = jobRow(id, "run");
      return row
        ? { kind: row.kind, origin_session: row.origin_session }
        : null;
    },
    manifest: (id) => readManifest(id),
    keptDir,
    keptRoot,
    simctl: () => simctl(),
    simHome,
    freeBytes,
    minFree: INSTALL_MIN_FREE,
    macName: thisMacName,
    usage: (l) => appendUsage(simHome(), l),
    now: () => Date.now(),
  };
}

/**
 * The switches a chat's call needs, read again after a wait (the route read
 * them on arrival): the hub's word, its sessions, and this Mac's "Let chats
 * use the simulator". The code to answer with, or null while all are on
 */
function switchedOff(
  dir: string
): "sim_off" | "agents_off" | "chats_off" | null {
  if (hubSimWord()?.on !== true) return "sim_off";
  if (hubAgents() !== true) return "agents_off";
  if (!chatsOn(dir)) return "chats_off";
  return null;
}

/** Starts on this Mac, one after another */
function oneStartAtATime<T>(f: () => Promise<T>): Promise<T> {
  const r = registry();
  const next = r.starting.then(f, f);
  r.starting = next.catch(() => {});
  return next;
}

/**
 * One chat's call, after the route's guards. A chat's calls on this Mac go
 * one at a time (the hub lets two through): a second answers busy, so two
 * starts at once can't both pass one device per chat
 */
export async function chatOp(
  op: ChatOp,
  chat: ChatWho & { hub: string },
  args: ChatArgs
): Promise<ChatMacAnswer> {
  if (op === "list") return chatOpNow(op, chat, args);
  const r = registry();
  if (r.busy.has(chat.session)) return refuse("busy", { retryS: 1 });
  r.busy.add(chat.session);
  try {
    return await chatOpNow(op, chat, args);
  } finally {
    r.busy.delete(chat.session);
  }
}

async function chatOpNow(
  op: ChatOp,
  chat: ChatWho & { hub: string },
  args: ChatArgs
): Promise<ChatMacAnswer> {
  const now = Date.now();
  prune(now);
  const dir = simHome();
  const settings = simSettingsHere();
  if (op === "list") {
    // Its own pace first, so a flood of lists starts no simctl
    const lim = limiterFor(chat.session).check("list", now);
    if ("code" in lim) return refuse(lim.code, { retryS: lim.retryS });
    limiterFor(chat.session).take("list", now);
  }
  const list = await listDevices(CHAT_LIST_MAX_AGE_MS);
  // The switches again after the wait: chats turned off meanwhile do nothing
  // (from here on the session's own count of switch-offs ends a call)
  const off = switchedOff(dir);
  if (off) return refuse(off);

  if (op === "list") {
    const started = ownStartedNow(dir, list);
    const view: ChatListAnswer = {
      most: settings.most,
      running: list.filter((d) => d.state === "booted" || d.state === "booting")
        .length,
      simulators: list.slice(0, 200).map((d) => {
        const user = chatUsing(d.udid);
        return {
          udid: d.udid,
          name: d.name,
          system: d.runtime,
          running: d.state === "booted" || d.state === "booting",
          startedByAgentOS: d.udid in started,
          ownerWatching: watching(d.udid) !== null,
          usedBy: user
            ? user.session === chat.session
              ? "this chat"
              : "another chat"
            : null,
          // The picker's own "never used" (simctl's lastUsedAt)
          ...(d.used ? {} : { neverUsed: true }),
        };
      }),
    };
    return { status: 200, json: view };
  }

  const found = findDevice(list, args.device ?? "");
  if ("code" in found)
    return refuse(found.code, { device: cleanName(args.device ?? "", 120) });
  const device = found.device;
  const ref = { udid: device.udid, name: device.name };

  // One device per chat at a time
  const last = registry().lastDevice.get(chat.session);
  if (
    last &&
    last.udid !== device.udid &&
    now - last.at < CHAT_IDLE_MS &&
    // still starting counts: a second start right after the first is refused
    list.some(
      (d) =>
        d.udid === last.udid && (d.state === "booted" || d.state === "booting")
    )
  )
    return refuse("one_device", { device: last.name });
  const used = () =>
    registry().lastDevice.set(chat.session, {
      udid: device.udid,
      name: device.name,
      at: Date.now(),
    });

  const limiter = limiterFor(chat.session);
  const caller: ChatCaller = {
    session: chat.session,
    title: chat.title,
    hub: chat.hub,
    limiter,
    budget: budgetFor(chat.session),
  };
  const usage = (
    kind: "start" | "stop" | "launch",
    extra: { bundle?: string; app?: string } = {}
  ) =>
    appendUsage(dir, {
      at: Date.now(),
      device: device.udid,
      name: device.name,
      who: "chat",
      client: null,
      via: "link",
      kind,
      n: 1,
      chat: { session: chat.session, title: chat.title, hub: chat.hub },
      ...extra,
    });

  switch (op) {
    case "start": {
      if (device.state === "booted" || device.state === "booting") {
        used();
        return done({ device: ref, state: "running" });
      }
      const lim = limiter.check("start", now);
      if ("code" in lim)
        return refuse(lim.code, { retryS: lim.retryS, minutes: lim.minutes });
      const r = await oneStartAtATime(async () => {
        // Looked at again inside the lock: another start may have just booted
        forgetDeviceList();
        const fresh = (await listDevices(0)).find(
          (d) => d.udid === device.udid
        );
        // Turned off while it waited for the start before it
        if (switchedOff(dir)) return { off: true as const };
        return startDevice(
          fresh ?? device,
          settings,
          dir,
          () => usage("start"),
          chat.session
        );
      });
      if ("off" in r) return refuse(switchedOff(dir) ?? "chats_off");
      if ("most" in r) return refuse("most", { most: r.most });
      if ("failed" in r) return refuse("start_failed", { device: device.name });
      limiter.take("start", now);
      used();
      return done({
        device: ref,
        state: "already" in r ? "running" : "starting",
        keepMinutes: settings.keepMinutes,
      });
    }
    case "stop": {
      // Only one this same chat started: never the owner's, nor another chat's
      if (ownStartedNow(dir, list)[device.udid]?.chat !== chat.session)
        return refuse("not_ours", { device: device.name });
      if ((existingSession(device.udid)?.viewerCount ?? 0) > 0)
        return refuse("owner_watching", { device: device.name });
      const user = chatUsing(device.udid);
      if (user && user.session !== chat.session)
        return refuse("other_chat", {
          device: device.name,
          retryS: Math.max(
            1,
            Math.ceil((user.last + CHAT_IDLE_MS - now) / 1000)
          ),
        });
      const stopped = await stopDevice(
        device,
        "desktop",
        `${device.name} was stopped by a chat.`
      );
      forgetDeviceList();
      // Still running: the start mark stays, so it is still this chat's
      if (!stopped) return refuse("stop_failed", { device: device.name });
      usage("stop");
      registry().lastDevice.delete(chat.session);
      return done({ device: ref, state: "shutdown" });
    }
  }

  if (!isRunning(device)) return refuse("not_running", { device: device.name });
  const s = sessionFor(device);

  switch (op) {
    case "screenshot": {
      const r = await s.chatShot(caller);
      if (!("ok" in r)) return refuse(r.code, r.params);
      used();
      return {
        status: 200,
        shot: {
          data: r.data,
          mime: r.mime,
          width: r.width,
          height: r.height,
          unit: r.unit,
          scale: r.scale,
          udid: device.udid,
          name: device.name,
        },
      };
    }
    case "tap":
    case "swipe":
    case "button":
    case "type":
    case "pose":
    case "rotate": {
      const r = await s.chatAct(
        caller,
        op === "tap"
          ? { kind: "tap", x: args.x!, y: args.y! }
          : op === "swipe"
            ? {
                kind: "swipe",
                x: args.x!,
                y: args.y!,
                toX: args.toX!,
                toY: args.toY!,
                durationMs: args.durationMs ?? CHAT_SWIPE_MS_DEFAULT,
              }
            : op === "button"
              ? { kind: "button", name: args.button! }
              : op === "pose"
                ? { kind: "pose", pose: args.pose! }
                : op === "rotate"
                  ? { kind: "rotate", direction: args.direction! }
                  : { kind: "type", text: args.text! }
      );
      if (!("ok" in r)) return refuse(r.code, r.params);
      used();
      return done(
        r.points ? { device: ref, points: r.points } : { device: ref }
      );
    }
    case "install": {
      if (!(hubCommands() && hubAgents() === true))
        return refuse("commands_off");
      const lim = limiter.check("install", now);
      if ("code" in lim)
        return refuse(lim.code, { retryS: lim.retryS, minutes: lim.minutes });
      // Through the driving lock: never while the owner uses the screen
      const r = await s.chatApp(caller, (recheck) => {
        limiter.take("install", Date.now());
        return installKept(chat, args.install!, ref, {
          ...installDeps(),
          // Just before simctl install (after installKept asks about
          // commands again): chats may have been turned off while the app
          // was unpacked, or the owner taken the screen
          beforeInstall: () => {
            const off = switchedOff(dir);
            return off ? { code: off } : recheck();
          },
        });
      });
      if (!("ok" in r)) return refuse(r.code, r.params);
      used();
      return done({ device: ref, app: r.app });
    }
    case "open": {
      const id = args.bundleId!;
      const lim = limiter.check("action", now);
      if ("code" in lim) return refuse(lim.code, { retryS: lim.retryS });
      // Through the driving lock: an app never comes to the front while
      // the owner uses the screen
      const r = await s.chatApp(caller, async (recheck) => {
        limiter.take("action", Date.now());
        if (!(await simctl().appInstalled(device.udid, id)))
          return { code: "not_installed" as const };
        const off = switchedOff(dir);
        if (off) return { code: off };
        const held = recheck();
        if (held) return held;
        return { launched: await simctl().launch(device.udid, id) };
      });
      if (!("launched" in r))
        return r.code === "not_installed"
          ? refuse("not_installed", { device: device.name })
          : refuse(r.code, r.params);
      if (r.launched.code !== 0) {
        const line = cleanName(
          r.launched.stderr
            .split("\n")
            .filter((l) => l.trim())
            .pop() ?? "",
          300
        );
        return refuse("open_failed", {
          device: device.name,
          ...(line ? { details: line } : {}),
        });
      }
      const name = (await appNameOf(device.udid, id)) ?? id;
      usage("launch", { bundle: id, ...(name !== id ? { app: name } : {}) });
      used();
      return done({ device: ref, app: { bundleId: id, name } });
    }
  }
  return refuse("bad_request");
}

/**
 * An installed app's own name, from its Info.plist on the device, for the
 * owner's Recent use ("opened Feather", not its bundle id); null when it
 * can't be read
 */
async function appNameOf(udid: string, id: string): Promise<string | null> {
  try {
    const s = simctl();
    const folder = await s.appContainer?.(udid, id);
    if (!folder) return null;
    const info = await s.readAppInfo(folder);
    return (
      cleanName(info?.CFBundleDisplayName) ||
      cleanName(info?.CFBundleName) ||
      null
    );
  } catch {
    return null;
  }
}

/** Tests only */
export function resetChatMac(): void {
  shared.__agentosSimChatMac = undefined;
}
