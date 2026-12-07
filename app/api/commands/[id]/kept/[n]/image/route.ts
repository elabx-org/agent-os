import { NextResponse } from "next/server";
import { commandCaller, noStore, refusedAnswer } from "@/lib/commands/guard";
import { KEPT_N, keptImage } from "@/lib/commands/kept-hub";
import { CMD_ID } from "@/lib/commands/types";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; n: string }> };

// POST /api/commands/[id]/kept/[n]/image - kept picture n (a pipeline
// screenshots step's PNG, or a kept file named as a picture), whole, for
// the user's own page to show. The user's page only, with its fresh proof;
// its size and hash checked against its machine's report, and served as
// the type its own bytes say (PNG, JPEG, GIF or WebP), never its name's
export async function POST(request: Request, { params }: Context) {
  const who = commandCaller(request, { write: true, userOnly: true });
  if ("no" in who) return who.no;
  const { id, n } = await params;
  if (!CMD_ID.test(id) || !KEPT_N.test(n))
    return NextResponse.json(
      { error: "Not that" },
      { status: 400, headers: noStore }
    );
  try {
    const { bytes, type } = await keptImage(id, n);
    return new Response(new Uint8Array(bytes), {
      headers: {
        ...noStore,
        "Content-Type": type,
        "Content-Length": String(bytes.length),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    return refusedAnswer(error);
  }
}
