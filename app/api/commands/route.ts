import { NextResponse } from "next/server";
import { commandCaller, noStore, refusedAnswer } from "@/lib/commands/guard";
import {
  createCommand,
  listCommands,
  runCommandAgain,
} from "@/lib/commands/hub";

export const dynamic = "force-dynamic";

// GET /api/commands[?limit=] - command runs, newest first. The user's page
// sees all; a chat only those it started. 404 with Labs' Runs off
export async function GET(request: Request) {
  const who = commandCaller(request);
  if ("no" in who) return who.no;
  const limit = Number(new URL(request.url).searchParams.get("limit")) || 50;
  return NextResponse.json(
    {
      commands: listCommands({
        session: "session" in who ? who.session : undefined,
        limit: Math.min(Math.max(limit, 1), 200),
      }),
    },
    { headers: noStore }
  );
}

// POST /api/commands - runs one command in a copy of the code.
// A chat: { machine, command, title?, limitMinutes?, keep? } on its own
// code; keep: up to 5 paths inside the code to keep when it ends.
// The user: the same with { code: { session } | { project } }, or
// { again: <id> }. Refused unless commands are on for that machine
export async function POST(request: Request) {
  const who = commandCaller(request, { write: true });
  if ("no" in who) return who.no;
  const body = (await request.json().catch(() => null)) as {
    machine?: unknown;
    command?: unknown;
    title?: unknown;
    limitMinutes?: unknown;
    keep?: unknown;
    code?: { session?: unknown; project?: unknown } | null;
    again?: unknown;
  } | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { error: "Which command, and where?" },
      { status: 400, headers: noStore }
    );
  }
  try {
    if ("user" in who && typeof body.again === "string") {
      return NextResponse.json(
        { command: runCommandAgain(body.again) },
        { headers: noStore }
      );
    }
    const command = createCommand({
      chat: "session" in who ? who.session : undefined,
      machine: body.machine,
      command: body.command,
      title: body.title,
      limitMinutes: body.limitMinutes,
      keep: body.keep,
      code:
        "user" in who && body.code && typeof body.code === "object"
          ? body.code
          : null,
      via: "session" in who ? "chat" : "user",
    });
    return NextResponse.json({ command }, { headers: noStore });
  } catch (error) {
    return refusedAnswer(error);
  }
}
