import { NextResponse } from "next/server";
import { commandCaller, noStore } from "@/lib/commands/guard";
import { commandTargets } from "@/lib/commands/hub";

export const dynamic = "force-dynamic";

// GET /api/commands/targets - where a command can run: this server and each
// linked machine, whether commands are on there, whether it can take one
// now (and why not), and how many run and wait there
export async function GET(request: Request) {
  const who = commandCaller(request);
  if ("no" in who) return who.no;
  return NextResponse.json({ targets: commandTargets() }, { headers: noStore });
}
