import { NextResponse } from "next/server";
import { isAgentOrigin } from "@/lib/agent-origin";
import { getFlag } from "@/lib/flags";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import { parseRunId, runPage, RUN_ID_MAX } from "@/lib/runs/page";
import { isUserPageRequest } from "@/lib/user-proof";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

type Context = { params: Promise<{ id: string }> };

// GET /api/runs/[id] - one run in full for its page (RunPageData): its
// steps, what a command's output says, kept files, earlier runs. The
// user's page only. Not on the link's lists (lib/link/agent-routes.ts)
export async function GET(request: Request, { params }: Context) {
  if (!getFlag("runs") || isMachineMode()) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  if (fromMachine(request) || isAgentOrigin(request)) {
    return NextResponse.json(
      { error: "user_only" },
      { status: 403, headers: noStore }
    );
  }
  if (!isUserPageRequest(request)) {
    return NextResponse.json(
      { error: "user_only", reason: "no_proof" },
      { status: 403, headers: noStore }
    );
  }
  let id: string;
  try {
    const raw = (await params).id;
    id = raw.length > RUN_ID_MAX * 3 ? "" : decodeURIComponent(raw);
  } catch {
    id = "";
  }
  if (!parseRunId(id)) {
    return NextResponse.json(
      { error: "Not a run" },
      { status: 400, headers: noStore }
    );
  }
  try {
    const page = await runPage(id);
    if (!page) {
      return NextResponse.json(
        { error: "No such run" },
        { status: 404, headers: noStore }
      );
    }
    return NextResponse.json(page, { headers: noStore });
  } catch (error) {
    console.error("[runs] page", error);
    return NextResponse.json(
      { error: "Could not read this run" },
      { status: 500, headers: noStore }
    );
  }
}
