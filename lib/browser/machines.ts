/**
 * The hub's side of "Chats on <machine> use its own browser": the owner's
 * switch per linked machine (kept in the chatBrowser preference's
 * `machines`, written only by POST /api/browser/settings {machine}), the
 * word each such machine is told down the link (lib/link/browser-word.ts),
 * and telling every machine when Labs' Browser for chats changes. Off by
 * default; the machine checks the word again before a chat's call.
 * Server only.
 */

import { getFlag, onFlagsSaved } from "../flags";
import { listMachines, type MachineRow } from "../link/store";
import { CAP_BROWSER } from "../link/browser-word";
import { browserLabOn, readBrowserSettings } from "./settings";
import type { BrowserMachineView } from "./types";

/** The word for one machine: Labs' flag here and the owner's switch for it */
export function browserWordFor(
  machine: Pick<MachineRow, "id" | "status">,
  on: { lab: boolean; machines: readonly string[] }
): boolean {
  return (
    on.lab && machine.status === "approved" && on.machines.includes(machine.id)
  );
}

/** lib/link/server.ts's browserFor */
export function hubBrowserFor(machine: MachineRow): boolean {
  return browserWordFor(machine, {
    lab: browserLabOn(),
    machines: readBrowserSettings().machines,
  });
}

interface LinkLike {
  presence(id: string): string;
  hasCap(id: string, cap: string): boolean | null;
  tellAgents(id: string): void;
  tellAgentsAll(): void;
}

const shared = globalThis as typeof globalThis & {
  __agentosLinkHub?: LinkLike;
  __agentosBrowserFlagWatch?: boolean;
};

/** Settings, Browser: each approved machine, whether it can, the switch */
export function machineViews(
  rows: readonly MachineRow[] = listMachines(),
  link: LinkLike | undefined = shared.__agentosLinkHub,
  machines: readonly string[] = readBrowserSettings().machines
): BrowserMachineView[] {
  return rows
    .filter((m) => m.status === "approved")
    .map((m) => {
      const online = link?.presence(m.id) === "online";
      return {
        id: m.id,
        name: m.name,
        online,
        able: online ? link?.hasCap(m.id, CAP_BROWSER) === true : null,
        on: machines.includes(m.id),
      };
    });
}

/** The owner changed a machine's switch: it hears at once */
export function tellMachineBrowser(id: string): void {
  try {
    shared.__agentosLinkHub?.tellAgents(id);
  } catch (error) {
    console.error("[browser] telling the machine:", error);
  }
}

function labHere(): boolean {
  try {
    return getFlag("chatBrowser");
  } catch {
    return false;
  }
}

/**
 * server.ts, once: when Labs' Browser for chats really changes, every
 * connected machine hears its word again (off closes its chats' browsers)
 */
export function watchBrowserFlag(): void {
  if (shared.__agentosBrowserFlagWatch) return;
  shared.__agentosBrowserFlagWatch = true;
  let last = labHere();
  onFlagsSaved((patch) => {
    if (!("chatBrowser" in patch)) return;
    const now = labHere();
    if (now === last) return;
    last = now;
    try {
      shared.__agentosLinkHub?.tellAgentsAll();
    } catch (error) {
      console.error("[browser] telling machines:", error);
    }
  });
}
