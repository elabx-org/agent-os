import { NextResponse } from "next/server";
import { commandCaller, noStore } from "@/lib/commands/guard";
import { commandView } from "@/lib/commands/hub";
import { readRange } from "@/lib/commands/log-store";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const NUMBER = /^\d{1,13}$/;
/** The most one read answers: the page reads the end of a log in one go */
const READ_MAX = 512 * 1024;

// GET /api/commands/[id]/log[?from=&max= | ?tail=] - its raw output as the
// hub has it, from a byte offset, or its last `tail` bytes: the user's page
// only (a chat reads it as text through /api/commands/[id]?tail=). Never
// shown as a page: bytes, attachment, no scripts. X-Log-From, X-Log-Size,
// X-Log-Final, X-Log-Dropped and X-Log-Cut-At say where it is
export async function GET(request: Request, { params }: Context) {
  const who = commandCaller(request, { userOnly: true });
  if ("no" in who) return who.no;
  const { id } = await params;
  const run = commandView(id);
  if (!run) {
    return NextResponse.json(
      { error: "No such run" },
      { status: 404, headers: noStore }
    );
  }
  if (run.log.gone) {
    return NextResponse.json(
      { error: "Its output was cleared to save space." },
      { status: 410, headers: noStore }
    );
  }
  const url = new URL(request.url);
  const tailText = url.searchParams.get("tail");
  const fromText = url.searchParams.get("from") ?? "0";
  const maxText = url.searchParams.get("max") ?? String(READ_MAX);
  if (
    !NUMBER.test(fromText) ||
    !NUMBER.test(maxText) ||
    (tailText !== null && !NUMBER.test(tailText))
  ) {
    return NextResponse.json(
      { error: "Not that" },
      { status: 400, headers: noStore }
    );
  }
  const tail =
    tailText === null
      ? null
      : Math.min(Math.max(Number(tailText), 1), READ_MAX);
  const from =
    tail === null ? Number(fromText) : Math.max(0, run.log.size - tail);
  const max = tail ?? Math.min(Math.max(Number(maxText), 1), READ_MAX);
  const range = await readRange(id, from, max);
  if (!range.ok) {
    return NextResponse.json(
      { error: "Past its end" },
      { status: range.status, headers: noStore }
    );
  }
  return new Response(new Uint8Array(range.bytes), {
    headers: {
      ...noStore,
      "Content-Type": "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Disposition": `attachment; filename="${id}.log"`,
      "X-Log-From": String(from),
      "X-Log-Size": String(range.size),
      "X-Log-Final": run.log.final ? "1" : "0",
      "X-Log-Dropped": String(run.log.dropped),
      "X-Log-Cut-At": run.log.cutAt === null ? "" : String(run.log.cutAt),
    },
  });
}
