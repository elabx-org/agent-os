import { NextResponse } from "next/server";
import { commandCaller, noStore } from "@/lib/commands/guard";
import { cancelCommandsOn } from "@/lib/commands/hub";
import { commandsHere, setCommandsHere } from "@/lib/commands/switch";
import { HERE } from "@/lib/commands/types";
import { ownerApproved } from "@/lib/owner-approval/gate";

export const dynamic = "force-dynamic";

// GET /api/commands/settings - { here }: whether chats may run commands on
// this server itself. The user's page only
export async function GET(request: Request) {
  const who = commandCaller(request, { userOnly: true });
  if ("no" in who) return who.no;
  return NextResponse.json({ here: commandsHere() }, { headers: noStore });
}

// PUT /api/commands/settings - { here: boolean }. Off cancels what runs or
// waits here ({ cancelled }). The user's alone
async function handlePut(request: Request) {
  const who = commandCaller(request, { write: true, userOnly: true });
  if ("no" in who) return who.no;
  const body = (await request.json().catch(() => null)) as {
    here?: unknown;
  } | null;
  if (typeof body?.here !== "boolean") {
    return NextResponse.json(
      { error: "On or off?" },
      { status: 400, headers: noStore }
    );
  }
  setCommandsHere(body.here);
  const cancelled = body.here ? 0 : await cancelCommandsOn(HERE, "switch_off");
  return NextResponse.json(
    { here: commandsHere(), cancelled },
    { headers: noStore }
  );
}

export const PUT = ownerApproved(handlePut);
