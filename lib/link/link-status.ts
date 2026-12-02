/**
 * What `agent-os link status` and `agent-os link wait` say about the link
 * state file a machine's AgentOS writes ($AGENT_OS_HOME/link-state.json,
 * lib/link/machine.ts). Pure, so scripts/agentos-link.ts stays thin.
 */

import { hubRefusalText } from "./hub-pin";
import { identityText } from "./identity-text";
import type { LinkStatusFile } from "./machine";

/**
 * `heldBack`: the hub commit this machine stays ahead of rather than go
 * back to (lib/link/update-rules.ts heldBackFrom)
 */
export function describeLink(
  file: LinkStatusFile | null,
  heldBack: string | null = null
): string {
  if (!file) return "Not connected yet";
  const { state } = file;
  switch (state.status) {
    case "linked": {
      const host = new URL(file.hubUrl).host;
      const linked = !file.updateTo
        ? `Linked to ${host}`
        : heldBack === file.updateTo
          ? `Linked to ${host} (it runs an older version of AgentOS; this machine stays on its own. To go back to it: agent-os link update ${file.updateTo} --allow-older)`
          : `Linked to ${host} (updating to match it)`;
      const identity = file.identity
        ? identityText(
            file.identity.stage,
            file.identity.proven === true,
            file.identity.from
          )
        : null;
      return identity ? `${linked}. ${identity}` : linked;
    }
    case "pending":
      return `Waiting for you to approve this machine in AgentOS (Settings, Machines). Code: ${state.code}`;
    case "signin":
      return "Sign-in needed: run  agent-os link signin";
    case "refused":
      if (state.reason === "removed") {
        return "This machine was removed in AgentOS. Add it again from Settings, Machines.";
      }
      return (
        hubRefusalText(state.reason) ??
        `AgentOS turned this machine away: ${state.reason}`
      );
    case "offline":
      return state.reason === "paused"
        ? "Off: run  agent-os link on"
        : "Can't reach AgentOS right now; trying again";
    default:
      return "Connecting";
  }
}

/**
 * One look while `agent-os link wait` waits, which starts right after the
 * service restarts with the new link settings (`since`). A refusal or a
 * sign-in written before then is the old service's, about the old settings:
 * it isn't the answer, so it is waited past, not reported.
 */
export function waitStep(
  file: LinkStatusFile | null,
  since: number,
  heldBack: string | null = null
): { line: string; done: "linked" | "failed" | null } {
  const status = file?.state.status;
  const stale =
    (status === "refused" || status === "signin") &&
    !(typeof file?.at === "number" && file.at >= since);
  if (!file || stale) return { line: describeLink(null), done: null };
  return {
    line: describeLink(file, heldBack),
    done:
      status === "linked"
        ? "linked"
        : status === "refused" || status === "signin"
          ? "failed"
          : null,
  };
}
