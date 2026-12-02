import { NextResponse } from "next/server";
import { commandCaller, noStore, refusedAnswer } from "@/lib/commands/guard";
import { removeRunKept } from "@/lib/commands/kept-hub";
import { CMD_ID } from "@/lib/commands/types";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

// DELETE /api/commands/[id]/kept - removes a command run's kept files from
// the machine that kept them, now: { kept }. The user's page only
export async function DELETE(request: Request, { params }: Context) {
  const who = commandCaller(request, { write: true, userOnly: true });
  if ("no" in who) return who.no;
  const { id } = await params;
  if (!CMD_ID.test(id)) {
    return NextResponse.json(
      { error: "Not that" },
      { status: 400, headers: noStore }
    );
  }
  try {
    return NextResponse.json(
      { kept: await removeRunKept(id) },
      { headers: noStore }
    );
  } catch (error) {
    return refusedAnswer(error);
  }
}
