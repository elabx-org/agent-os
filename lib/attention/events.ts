/**
 * Where notifications meet the owner's marks (server only). Every session
 * event passes through lib/push/history.ts recordNotification, local ones
 * and a linked machine's (lib/link/notices.ts, with machineId), so that is
 * where "something worth knowing happened" is stamped and where a snoozed
 * session's entry is recorded as quiet. sendPush asks snoozeHold before any
 * channel. With the newLook flag off none of this reads or writes anything.
 */

import { getFlag } from "../flags";
import { quietKind, snoozeHoldVerdict } from "./rules";
import {
  carryMarks,
  clearAsking,
  getMark,
  hubSnoozed,
  snoozesForMachine,
  stampEvent,
} from "./store";
import {
  isMarkId,
  isMarkMachine,
  type EventKind,
  type MarkMachine,
} from "./types";

interface Notice {
  kind: string;
  sessionId?: string;
  machineId?: string;
  /** A safety notice ("Full access switched on"): never quieted */
  alwaysTell?: boolean;
  /**
   * About a run the session started, not the session's own turn (Labs'
   * Runs): a snooze still quiets it, but the chat isn't stamped as having
   * finished a turn
   */
  aboutRun?: boolean;
}

const EVENTS: Record<string, EventKind> = {
  needsYou: "needsYou",
  finished: "finished",
  limited: "limited",
};

/** The mark's key, or null when the notice names no session we can key */
function keyOf(n: Notice): { machine: string; id: string } | null {
  const machine = n.machineId ?? "";
  if (!isMarkId(n.sessionId) || !isMarkMachine(machine)) return null;
  return { machine, id: n.sessionId };
}

/**
 * On a linked machine: the host of the hub it links to, set by
 * lib/link/machine.ts startMachineLink (on globalThis, as importing it here
 * would be a cycle). The hub's snoozes count only for that hub
 */
const shared = globalThis as unknown as { __agentosHubSnoozeHost?: string };

/**
 * This server's own session is snoozed by its hub (CAP_MARKS), for a kind a
 * snooze quiets. Not gated on this machine's own flag: the hub's flag
 * governs, and it sends an empty list when off
 */
function hubQuiets(
  key: { machine: string; id: string },
  quietable: boolean,
  now: number
): boolean {
  const host = shared.__agentosHubSnoozeHost;
  if (!quietable || key.machine !== "" || !host) return false;
  try {
    return hubSnoozed(host, key.id, now);
  } catch {
    return false;
  }
}

export function flagOn(): boolean {
  try {
    return getFlag("newLook");
  } catch {
    return false;
  }
}

/**
 * Stamps the event and says whether a snooze quiets it. Never throws: a
 * database error can't block a notification
 */
export function onRecorded(
  n: Notice,
  now = Date.now()
): { quiet: boolean; heldByHub?: boolean } {
  const event = n.alwaysTell || n.aboutRun ? undefined : EVENTS[n.kind];
  const quietable = quietKind(n.kind, n.alwaysTell);
  // Nothing to stamp and nothing a snooze could quiet: no flag read at all
  if (!event && !quietable) return { quiet: false };
  const key = keyOf(n);
  if (!key) return { quiet: false };
  const byHub = hubQuiets(key, quietable, now);
  if (!flagOn())
    return byHub ? { quiet: true, heldByHub: true } : { quiet: false };
  try {
    const mark = getMark(key.machine, key.id);
    const own = snoozeHoldVerdict({
      flagOn: true,
      mark,
      kind: n.kind,
      alwaysTell: n.alwaysTell,
      now,
    });
    if (event) stampEvent(key.machine, key.id, event, now);
    if (own) return { quiet: true };
    return byHub ? { quiet: true, heldByHub: true } : { quiet: false };
  } catch (error) {
    console.error("[attention] event:", error);
    return byHub ? { quiet: true, heldByHub: true } : { quiet: false };
  }
}

/** Whether sendPush holds this message back for a snooze */
export function snoozeHold(n: Notice, now = Date.now()): boolean {
  if (!quietKind(n.kind, n.alwaysTell)) return false;
  const key = keyOf(n);
  if (!key) return false;
  if (hubQuiets(key, true, now)) return true;
  if (!flagOn()) return false;
  try {
    return snoozeHoldVerdict({
      flagOn: true,
      mark: getMark(key.machine, key.id),
      kind: n.kind,
      alwaysTell: n.alwaysTell,
      now,
    });
  } catch {
    return false;
  }
}

/** This server's session went back to work: its prompt was answered */
export function onRunning(sessionId: string): void {
  if (!isMarkId(sessionId) || !flagOn()) return;
  try {
    clearAsking("", sessionId);
  } catch {
    // Only a mark: the session runs regardless
  }
}

/**
 * A move this hub ran finished (lib/link/move.ts), or the hub continued a
 * machine's session from its copy (lib/backup/takeover.ts): the note and
 * pins kept under the machine's key follow the session to where it runs
 * now. "hub" is this server's own key (''). A move out of the hub is
 * carried by the hub's move-out finish route instead. Safe to run twice,
 * and a note already at the destination is kept
 */
export function carryAfterMove(from: string, to: string, id: string): void {
  const key = (ref: string) => (ref === "hub" ? "" : ref);
  const fromKey = key(from);
  const toKey = key(to);
  if (!isMarkId(id) || !isMarkMachine(fromKey) || !isMarkMachine(toKey)) return;
  if (!fromKey.startsWith("m_") || fromKey === toKey || !flagOn()) return;
  try {
    carryMarks(fromKey, toKey, id);
  } catch (error) {
    console.error("[attention] carrying marks:", error);
  }
}

/**
 * On the hub: what a linked machine is told of its snoozed sessions
 * (lib/link/hub.ts, CAP_MARKS). Empty with the new look off, so the
 * machine stops honouring snoozes the hub itself ignores
 */
export function snoozesToTell(
  machineId: string,
  now = Date.now()
): { sessionId: string; ms: number | null }[] {
  if (!/^m_[0-9a-f]{12}$/.test(machineId) || !flagOn()) return [];
  return snoozesForMachine(machineId as MarkMachine, now);
}
