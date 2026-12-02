import { NextResponse } from "next/server";
import { agentActorSessionId } from "@/lib/agent-actions";
import { isAgentOrigin } from "@/lib/agent-origin";
import { getFlag } from "@/lib/flags";
import { parseRunQuery } from "@/lib/runs/format";
import { listRuns, type RunScope } from "@/lib/runs/server";
import { isUserPageRequest } from "@/lib/user-proof";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

// GET /api/runs[?state=&source=&project=&machine=&session=&limit=&before=]
// - RunsResponse: everything that ran or runs here (jobs sent to machines,
// script runs, workflows, background agents), newest first. Labs' Runs.
// The user's page sees all of it. A session's tool sees only the runs it
// started, no more than GET /api/jobs and its own subagents route show it.
// Not on the link's lists (lib/link/agent-routes.ts): a session on another
// machine can't reach it, and nothing here asks a machine anything
export async function GET(request: Request) {
  if (!getFlag("runs")) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  let scope: RunScope;
  if (isAgentOrigin(request)) {
    const session = agentActorSessionId(request);
    if (!session) {
      return NextResponse.json({ error: "Which session?" }, { status: 403 });
    }
    scope = { agentSession: session };
  } else if (!isUserPageRequest(request)) {
    return NextResponse.json(
      { error: "user_only", reason: "no_proof" },
      { status: 403 }
    );
  } else {
    scope = { all: true };
  }
  try {
    const query = parseRunQuery(new URL(request.url).searchParams);
    return NextResponse.json(await listRuns(query, scope), {
      headers: noStore,
    });
  } catch (error) {
    console.error("[runs]", error);
    return NextResponse.json(
      { error: "Could not read the runs" },
      { status: 500, headers: noStore }
    );
  }
}
