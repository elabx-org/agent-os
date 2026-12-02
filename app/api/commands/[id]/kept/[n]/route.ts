import { NextResponse } from "next/server";
import { isAgentOrigin } from "@/lib/agent-origin";
import {
  commandCaller,
  commandsOff,
  noStore,
  refusedAnswer,
} from "@/lib/commands/guard";
import {
  KEPT_N,
  KEPT_WORDS,
  keptStream,
  keptTicket,
  takeTicket,
} from "@/lib/commands/kept-hub";
import { CMD_ID } from "@/lib/commands/types";
import { fromMachine } from "@/lib/link/from-machine";
import { isUserPageRequest } from "@/lib/user-proof";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; n: string }> };

const refuse = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: noStore });

// POST /api/commands/[id]/kept/[n] - a ticket to download a command run's
// kept file n: { url, name, size }. The user's page only, with its fresh
// proof; checks the file can be had now, so a refusal is said in words
export async function POST(request: Request, { params }: Context) {
  const who = commandCaller(request, { write: true, userOnly: true });
  if ("no" in who) return who.no;
  const { id, n } = await params;
  if (!CMD_ID.test(id) || !KEPT_N.test(n)) return refuse("Not that", 400);
  try {
    return NextResponse.json(await keptTicket(id, n), { headers: noStore });
  } catch (error) {
    return refusedAnswer(error);
  }
}

// GET /api/commands/[id]/kept/[n]?t=<ticket>&machine=hub - the file itself,
// streamed from the machine that kept it (never stored here). A navigation
// from the user's own page with a ticket it just got: always an
// attachment, of one fixed type, never shown as a page
export async function GET(request: Request, { params }: Context) {
  const off = commandsOff();
  if (off) return off;
  if (fromMachine(request) || isAgentOrigin(request)) {
    return refuse("user_only", 403);
  }
  if (!isUserPageRequest(request)) return refuse("user_only", 403);
  const { id, n } = await params;
  if (!CMD_ID.test(id) || !KEPT_N.test(n)) return refuse("Not that", 400);
  const ticket = new URL(request.url).searchParams.get("t") ?? "";
  if (!takeTicket(ticket, id, Number(n))) return refuse(KEPT_WORDS.ticket, 403);
  try {
    const { body, name, size } = keptStream(id, Number(n));
    return new Response(body, {
      headers: {
        ...noStore,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(size),
        "Content-Disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    return refusedAnswer(error);
  }
}
