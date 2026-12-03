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
