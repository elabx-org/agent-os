/**
 * The hub's guard for app/api/link/inbox/approval/*: only a linked
 * machine's own AgentOS (the link's per-boot proof and the tunnel's machine
 * id, never anything the machine sends), only with Labs' phoneApproval on,
 * and only so often. Server only.
 */

import { HUB_PEER } from "../link/protocol";
import { requireLinkMachine } from "../link/up-guard";
import type { MachineRow } from "../link/store";
import { approvalsOff } from "./gate";
import { answer } from "./http";
import { macCallAllowed } from "./mac-link";

export function macInbox(
  request: Request,
  what: "call" | "enrol" = "call"
): { ok: true; machine: MachineRow } | { ok: false; response: Response } {
  const link = requireLinkMachine(request);
  if (!link.ok) return link;
  // On a linked machine its hub is a peer too: never an approver here
  if (link.machine.id === HUB_PEER)
    return {
      ok: false,
      response: answer({ error: "not_allowed_from_machine" }, 403),
    };
  const off = approvalsOff();
  if (off) return { ok: false, response: off };
  const now = Date.now();
  if (
    !macCallAllowed(link.machine.id, "call", now) ||
    (what === "enrol" && !macCallAllowed(link.machine.id, "enrol", now))
  )
    return { ok: false, response: answer({ error: "too_many" }, 429) };
  return link;
}

/** The asking Mac, for the approval log */
export const macAsker = (machine: MachineRow) =>
  `${machine.name || "Mac"}, AgentOS Mac app`;
