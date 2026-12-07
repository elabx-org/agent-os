/**
 * Labs' Automations: whether a chat is an automation run's, so the push
 * watcher leaves its "finished" to the run (lib/automations/finish.ts),
 * which tells the owner by the automation's own choice. Server only.
 */

import { getDb } from "@/lib/db";
import { getFlag } from "@/lib/flags";
import { isMachineMode } from "@/lib/link/machine";
import { automationStore } from "./store";

export function automationChat(sessionId: string): boolean {
  if (isMachineMode() || !getFlag("automations")) return false;
  try {
    return automationStore(getDb()).isAutomationChat(sessionId);
  } catch {
    return false;
  }
}
