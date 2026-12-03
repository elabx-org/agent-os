import os from "node:os";
import { NextResponse } from "next/server";
import { isAgentOrigin } from "@/lib/agent-origin";
import { getFlag } from "@/lib/flags";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import { CAP_SIM } from "@/lib/link/sim-word";
import { linkHub } from "@/lib/link/server";
import { listMachines, serverName } from "@/lib/link/store";
import { ownerOnly } from "@/lib/owner-only";
import { hubChatsOn, hubSimOn, simSettingsFor } from "@/lib/sim/hub-word";
import { json, refused } from "@/lib/sim/http";
import { simSettingsHere } from "@/lib/sim/gate";
import { simPlatform } from "@/lib/sim/platform";
import { SIM_V, type SimTarget, type SimTargetsView } from "@/lib/sim/protocol";
import { thisMacName } from "@/lib/sim/sessions";

export const dynamic = "force-dynamic";

// POST /api/sim/targets - where the owner's page can watch a simulator:
// on the hub, every approved Mac (ready, older or offline) and the hub
// itself when it is a Mac; on a linked Mac, itself. The owner's page only.
// 404 while Labs' iOS Simulator is off
export async function POST(request: Request): Promise<NextResponse> {
  const machineMode = isMachineMode();
  if (machineMode && !simPlatform()) return refused("not_found", 404);
  if (fromMachine(request) || isAgentOrigin(request))
    return refused("user_only", 403);
  const owner = ownerOnly(request);
  if (owner) {
    owner.headers.set("Cache-Control", "no-store");
    return owner;
  }
  const mac = thisMacName();
  const here = (): SimTarget => ({
    id: "here",
    name: mac,
    kind: "here",
    presence: "online",
    platform: process.platform,
    state: "ready",
    settings: simSettingsHere(),
  });
  if (machineMode) {
    if (!getFlag("simulator")) return refused("not_found", 404);
    const view: SimTargetsView = {
      v: SIM_V,
      hubName: mac,
      targets: [here()],
    };
    return json(view);
  }
  if (!hubSimOn()) return refused("not_found", 404);
  const hub = linkHub();
  // A Mac that can show its simulator names sim1 while linked; an older
  // Mac doesn't. Other machines (no sim1, not a Mac) aren't listed
  const targets: SimTarget[] = [];
  for (const m of listMachines()) {
    if (m.status !== "approved") continue;
    const cap = hub.hasCap(m.id, CAP_SIM);
    if (cap !== true && m.platform !== "darwin") continue;
    targets.push({
      id: m.id,
      name: m.name,
      kind: "machine",
      presence: cap === null ? "offline" : "online",
      platform: m.platform ?? "",
      state: cap === null ? "offline" : cap ? "ready" : "older",
      settings: simSettingsFor(m.id),
      chats: hubChatsOn(m.id),
    });
  }
  if (simPlatform()) targets.unshift(here());
  const view: SimTargetsView = {
    v: SIM_V,
    hubName: serverName() || os.hostname(),
    targets,
  };
  return json(view);
}
