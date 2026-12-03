import { NextResponse } from "next/server";
import { isAgentOrigin } from "@/lib/agent-origin";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import { ownerOnly } from "@/lib/owner-only";
import { listMachines } from "@/lib/link/store";
import { simChatUses } from "@/lib/sim/chat-hub";
import { hubChatsMachines, hubSimOn } from "@/lib/sim/hub-word";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

// POST /api/sim/chats - which chats on this server use a simulator now
// (SimChatsView), for the owner's sign outside the simulator panel. The
// owner's page only; 404 with Labs' iOS Simulator off or on a linked Mac
export async function POST(request: Request) {
  if (isMachineMode() || !hubSimOn())
    return NextResponse.json(
      { error: "not_found" },
      { status: 404, headers: noStore }
    );
  if (fromMachine(request) || isAgentOrigin(request))
    return NextResponse.json(
      { error: "user_only" },
      { status: 403, headers: noStore }
    );
  const owner = ownerOnly(request);
  if (owner) {
    owner.headers.set("Cache-Control", "no-store");
    return owner;
  }
  const approved = listMachines()
    // Only Macs whose sessions here may use them count as allowing chats
    .filter((m) => m.status === "approved" && m.agents === 1)
    .map((m) => m.id);
  return NextResponse.json(
    simChatUses(Date.now(), hubChatsMachines(approved)),
    { headers: noStore }
  );
}
