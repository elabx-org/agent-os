/**
 * The one line that says how a machine holds its hub's identity
 * (lib/link/hub-pin.ts), for `agent-os link status` on the machine and its
 * row in the hub's Settings, Machines. Pure, so both can use it.
 */

import type { PinStage } from "./protocol";

/** A day the owner reads, such as "5 Dec 2026" */
export function pinDate(at: number): string {
  return new Date(at).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/**
 * stage: how the machine holds it; proven: the hub proved it on this
 * connection; from: when the hub asks machines to insist on it. Null when
 * there is nothing to say (nothing pinned).
 */
export function identityText(
  stage: PinStage | null | undefined,
  proven: boolean,
  from: number | null | undefined
): string | null {
  if (stage === "enforced") return "Checks this hub's identity.";
  if (stage !== "remembered") return null;
  if (!proven) {
    return "Remembers this hub's identity, but the hub didn't prove it this time: it runs an older AgentOS. Update the hub to have it checked again.";
  }
  return typeof from === "number" && Number.isFinite(from)
    ? `Remembers this hub's identity. It will insist on it from ${pinDate(from)}.`
    : "Remembers this hub's identity.";
}
