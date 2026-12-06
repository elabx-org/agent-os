import { NextResponse } from "next/server";
import { isAgentOrigin } from "@/lib/agent-origin";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import { linkHub } from "@/lib/link/server";
import { machineById } from "@/lib/link/store";
import { ownerOnly } from "@/lib/owner-only";
import { dropMachineUses } from "@/lib/sim/chat-hub";
import { endMachineGrants } from "@/lib/sim/chat-grants";
import { realGrantDeps } from "@/lib/sim/chat-grants-real";
import {
  hubChatsOn,
  hubSimOn,
  saveSimSettings,
  setHubChats,
  simSettingsFor,
} from "@/lib/sim/hub-word";
import { json, readBody, refused } from "@/lib/sim/http";
import {
  KEEP_CHOICES,
  MOST_CHOICES,
  type SimSettings,
} from "@/lib/sim/protocol";
import { ownerApproved } from "@/lib/owner-approval/gate";

export const dynamic = "force-dynamic";

const MACHINE_ID = /^m_[0-9a-f]{12}$/;

// POST /api/sim/settings {machineId, keepMinutes, most} - the owner's two
// settings for one Mac's simulator, kept on the hub and sent to that Mac in
// its sim word at once. The owner's page only; 404 while Labs' iOS
// Simulator is off
async function handlePost(request: Request): Promise<NextResponse> {
  if (isMachineMode() || !hubSimOn()) return refused("not_found", 404);
  if (fromMachine(request) || isAgentOrigin(request))
    return refused("user_only", 403);
  const owner = ownerOnly(request);
  if (owner) {
    owner.headers.set("Cache-Control", "no-store");
    return owner;
  }
  const read = await readBody(request);
  if ("no" in read) return read.no;
  const { machineId, keepMinutes, most } = read.body;
  // {machineId, chats}: the hub's half of "Let chats use the simulator"
  // (the Mac keeps its own, set by POST /api/sim {op: "chats"} there)
  if ("chats" in read.body) {
    const { chats } = read.body;
    if (
      typeof machineId !== "string" ||
      !MACHINE_ID.test(machineId) ||
      typeof chats !== "boolean" ||
      Object.keys(read.body).length !== 2
    )
      return refused("bad_request", 400);
    const machine = machineById(machineId);
    if (machine?.status !== "approved") return refused("not_found", 404);
    setHubChats(machineId, chats);
    if (!chats) {
      dropMachineUses(machineId);
      // Every chat's grant there ends; temporary simulators are deleted
      void endMachineGrants(machineId, realGrantDeps()).catch((error) =>
        console.error("[sim] ending grants:", error)
      );
    }
    return json({ chats: hubChatsOn(machineId) });
  }
  if (
    typeof machineId !== "string" ||
    !MACHINE_ID.test(machineId) ||
    !KEEP_CHOICES.includes(keepMinutes as SimSettings["keepMinutes"]) ||
    !MOST_CHOICES.includes(most as SimSettings["most"])
  )
    return refused("bad_request", 400);
  const machine = machineById(machineId);
  if (machine?.status !== "approved") return refused("not_found", 404);
  saveSimSettings(machineId, {
    keepMinutes: keepMinutes as SimSettings["keepMinutes"],
    most: most as SimSettings["most"],
  });
  try {
    linkHub().tellAgents(machineId);
  } catch (error) {
    console.error("[sim] telling the machine:", error);
  }
  return json({ settings: simSettingsFor(machineId) });
}

export const POST = ownerApproved(handlePost);
