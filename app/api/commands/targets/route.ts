import { NextResponse } from "next/server";
import { commandCaller, noStore } from "@/lib/commands/guard";
import { codeChoices, commandTargets } from "@/lib/commands/hub";

export const dynamic = "force-dynamic";

// GET /api/commands/targets - for the user's Run a command form: where a
// command can run (this server and each linked machine, whether commands
// are on there, whether it can take one now and why not, how many run and
// wait there), and whose code it can run on (this server's chats and
// projects). The user's page only: a chat names its machine and runs on
// its own code
export async function GET(request: Request) {
  const who = commandCaller(request, { userOnly: true });
  if ("no" in who) return who.no;
  return NextResponse.json(
    { targets: commandTargets(), code: codeChoices() },
    { headers: noStore }
  );
}
