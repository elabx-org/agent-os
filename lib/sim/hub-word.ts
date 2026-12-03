/**
 * The hub's side of the simulator: whether it is on here (Labs "simulator"
 * and "machines"), the owner's two settings per Mac (preference
 * "simulator": {[machineId]: {keepMinutes, most}}, no migration), the word
 * each linked Mac is sent (lib/link/sim-word.ts), and telling them all when
 * a flag changes.
 */
import { getDb, queries } from "../db";
import { getFlag, onFlagsSaved } from "../flags";
import type { MachineRow } from "../link/store";
import type { SimWord } from "../link/sim-word";
import {
  KEEP_CHOICES,
  MOST_CHOICES,
  SIM_SETTINGS_DEFAULT,
  type SimSettings,
} from "./protocol";

export const SIM_PREFERENCE_KEY = "simulator";

/** The simulator is on on this hub: Labs' iOS Simulator, which needs Linked machines */
export function hubSimOn(): boolean {
  try {
    return getFlag("machines") && getFlag("simulator");
  } catch {
    return false;
  }
}

function readAll(): Record<string, unknown> {
  try {
    const row = queries.getPreference(getDb()).get(SIM_PREFERENCE_KEY) as
      | { value: string }
      | undefined;
    const v = row ? JSON.parse(row.value) : null;
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** Pure: one Mac's settings from the stored value, defaults for anything off */
export function settingsOf(v: unknown): SimSettings {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return {
    keepMinutes: KEEP_CHOICES.includes(
      o.keepMinutes as SimSettings["keepMinutes"]
    )
      ? (o.keepMinutes as SimSettings["keepMinutes"])
      : SIM_SETTINGS_DEFAULT.keepMinutes,
    most: MOST_CHOICES.includes(o.most as SimSettings["most"])
      ? (o.most as SimSettings["most"])
      : SIM_SETTINGS_DEFAULT.most,
  };
}

export function simSettingsFor(machineId: string): SimSettings {
  return settingsOf(readAll()[machineId]);
}

export function saveSimSettings(machineId: string, s: SimSettings): void {
  const db = getDb();
  db.transaction(() => {
    const all = readAll();
    all[machineId] = { keepMinutes: s.keepMinutes, most: s.most };
    queries.upsertPreference(db).run(SIM_PREFERENCE_KEY, JSON.stringify(all));
  })();
}

/** The word a linked Mac is sent in its welcome and agents frames */
export function simWordFor(machine: Pick<MachineRow, "id">): SimWord {
  return { on: hubSimOn(), ...simSettingsFor(machine.id) };
}

const shared = globalThis as typeof globalThis & {
  __agentosSimFlagWatch?: boolean;
  __agentosLinkHub?: { tellAgentsAll?: () => void };
};

/** Labs' iOS Simulator on this computer itself; off when unreadable */
function simFlagHere(): boolean {
  try {
    return getFlag("simulator");
  } catch {
    return false;
  }
}

/**
 * server.ts, once: when Labs' iOS Simulator or Linked machines really
 * changes, every connected Mac hears the new word at once (on a hub), and
 * pages on this computer that watch its own simulator close when it went
 * off. Labs sends every flag on each switch, so a save that leaves both as
 * they were sends nothing.
 */
export function watchSimFlag(): void {
  if (shared.__agentosSimFlagWatch) return;
  shared.__agentosSimFlagWatch = true;
  let last = { hub: hubSimOn(), here: simFlagHere() };
  onFlagsSaved((patch) => {
    if (!("simulator" in patch) && !("machines" in patch)) return;
    const now = { hub: hubSimOn(), here: simFlagHere() };
    const was = last;
    last = now;
    if (now.hub !== was.hub) {
      try {
        shared.__agentosLinkHub?.tellAgentsAll?.();
      } catch (error) {
        console.error("[sim] telling machines:", error);
      }
    }
    if (was.here && !now.here)
      void import("./sessions").then((m) => m.simFlagOffHere()).catch(() => {});
  });
}

// ---------- "Let chats use the simulator", the hub's half ----------

/**
 * The owner's "Let chats use the simulator" for each Mac, kept on the hub
 * too ({[machineId]: {on, at}}). A chat's call needs this AND the Mac's own
 * switch (lib/sim/chat-switch.ts): a process on the Mac can write the Mac's
 * file, and a hub can't write it, so neither side alone turns chats on.
 * Written only by the owner's page (POST /api/sim/settings {machineId,
 * chats}); PUT /api/preferences refuses this key without the user's proof.
 * Never part of the word a Mac is sent
 */
export const SIM_CHATS_PREFERENCE_KEY = "simulatorChats";

function readChats(): Record<string, unknown> {
  try {
    const row = queries.getPreference(getDb()).get(SIM_CHATS_PREFERENCE_KEY) as
      | { value: string }
      | undefined;
    const v = row ? JSON.parse(row.value) : null;
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** Pure: the stored value says on for this Mac; anything else is off */
export function chatsOnIn(all: unknown, machineId: string): boolean {
  if (!all || typeof all !== "object" || Array.isArray(all)) return false;
  const v = (all as Record<string, unknown>)[machineId];
  return !!v && typeof v === "object" && (v as { on?: unknown }).on === true;
}

/** The owner let chats use this Mac's simulator, on the hub's side */
export function hubChatsOn(machineId: string): boolean {
  return chatsOnIn(readChats(), machineId);
}

/** The Macs (of these) the owner let chats use, on the hub's side */
export function hubChatsMachines(ids: readonly string[]): string[] {
  const all = readChats();
  return ids.filter((id) => chatsOnIn(all, id));
}

export function setHubChats(machineId: string, on: boolean): void {
  const db = getDb();
  db.transaction(() => {
    const all = readChats();
    if (on) all[machineId] = { on: true, at: Date.now() };
    else delete all[machineId];
    queries
      .upsertPreference(db)
      .run(SIM_CHATS_PREFERENCE_KEY, JSON.stringify(all));
  })();
}
