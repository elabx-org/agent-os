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
    // A hub gone back to an older version looks the same as something on
    // the network taking the proof out, so the line says both
    return "Remembers this hub's identity, but the hub didn't prove it this time, so this link isn't checked or encrypted. The hub may be running an older AgentOS. If it is up to date, something on the network between them is interfering.";
  }
  return typeof from === "number" && Number.isFinite(from)
    ? `Remembers this hub's identity. It will insist on it from ${pinDate(from)}.`
    : "Remembers this hub's identity.";
}

/**
 * The same, as the hub says it about one of its machines (Settings,
 * Machines). lost: it checked this server on an earlier connection and
 * doesn't on this one.
 */
export function identityTextOnHub(
  stage: PinStage | null | undefined,
  from: number | null | undefined,
  lost: boolean
): string | null {
  if (stage === "enforced") return "Checks this server's identity.";
  if (stage === "remembered") {
    return typeof from === "number" && Number.isFinite(from)
      ? `Remembers this server's identity. It will insist on it from ${pinDate(from)}.`
      : "Remembers this server's identity.";
  }
  return lost
    ? "Linked without the identity check it used before, so this link isn't checked or encrypted. It may be running an older AgentOS. If it is up to date, something on the network between them is interfering."
    : null;
}
