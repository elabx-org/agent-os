import { NextResponse } from "next/server";
import { commandCaller, noStore, refusedAnswer } from "@/lib/commands/guard";
import {
  commandTail,
  commandView,
  liveTailOf,
  startedBy,
  stopCommandRun,
  waitForCommand,
} from "@/lib/commands/hub";
import {
  commandResultText,
  waitSeconds,
  type CommandRun,
} from "@/lib/commands/types";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const none = () =>
  NextResponse.json(
    { error: "No such run" },
    { status: 404, headers: noStore }
  );

// GET /api/commands/[id][?wait=seconds&tail=lines] - one run. With wait (25
// at most), answers when it is over (and its output is all here), or after
// that long.
// With tail, the last lines of its output as plain text (at most 200). A
// chat sees only runs it started
export async function GET(request: Request, { params }: Context) {
  const who = commandCaller(request);
  if ("no" in who) return who.no;
  const { id } = await params;
  const url = new URL(request.url);
  const wait = waitSeconds(url.searchParams.get("wait"));
  const lines = Number(url.searchParams.get("tail")) || 0;
  const mine = (run: CommandRun | null): run is CommandRun =>
    !!run && ("user" in who || startedBy(run, who.session));
  // Whose it is, before anything waits on it
  if (!mine(commandView(id))) return none();
  const run =
    wait > 0 ? await waitForCommand(id, wait * 1000) : commandView(id);
  if (!mine(run)) return none();
  return NextResponse.json(
    {
      command: run,
      text: commandResultText(run, Date.now()),
      ...(lines > 0 ? { tail: await commandTail(run, lines) } : {}),
      // The newest output while its middle is held back: the user's only
      ...("user" in who ? { live: liveTailOf(run) } : {}),
    },
    { headers: noStore }
  );
}

// DELETE /api/commands/[id] - cancels it; its output still comes in to the end
export async function DELETE(request: Request, { params }: Context) {
  const who = commandCaller(request, { write: true });
  if ("no" in who) return who.no;
  const { id } = await params;
  try {
    const run = await stopCommandRun(
      id,
      "session" in who ? who.session : undefined
    );
    return run
      ? NextResponse.json({ command: run }, { headers: noStore })
      : none();
  } catch (error) {
    return refusedAnswer(error);
  }
}
