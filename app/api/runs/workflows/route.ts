import { NextResponse } from "next/server";
import { isAgentOrigin } from "@/lib/agent-origin";
import { readJson } from "@/lib/attention/http";
import { fromMachine } from "@/lib/link/from-machine";
import { ownerOnly } from "@/lib/owner-only";
import {
  MACHINE_SESSION_ID,
  WORKFLOWS_V,
  clipRunForHub,
  clipDetailForHub,
} from "@/lib/runs/machine-workflows";
import { workflowParts } from "@/lib/runs/page";
import { listRuns } from "@/lib/runs/server";
import { WORKFLOW_RUN_ID } from "@/lib/runs/types";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };
const BODY_MAX = 2048;
const LIST_MAX = 100;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: noStore });

// POST /api/runs/workflows {op:"list"} | {op:"page", sessionId, runId} -
// this server's workflow runs, for the owner's page on the hub reading
// through its relay (/m/<id>/api/runs/workflows). POST so the browser's
// Origin travels and requireUser holds on both sides. The owner only: not
// on the link's lists (lib/link/agent-routes.ts), and refused to another
// machine's session and to any agent. Reads only; the hub's page checks
// everything it gets back
export async function POST(request: Request) {
  if (fromMachine(request) || isAgentOrigin(request)) {
    return json({ error: "user_only" }, 403);
  }
  const refused = ownerOnly(request);
  if (refused) {
    refused.headers.set("Cache-Control", "no-store");
    return refused;
  }
  const read = await readJson(request, BODY_MAX);
  if ("refused" in read) return read.refused;
  const { body } = read;
  try {
    if (body.op === "list") {
      const list = await listRuns(
        {
          state: "all",
          sources: ["workflow"],
          project: null,
          machine: null,
          session: null,
          limit: LIST_MAX,
          before: null,
        },
        { all: true }
      );
      return json({
        v: WORKFLOWS_V,
        runs: list.runs.map(clipRunForHub),
        ok: list.sources.workflow !== "error",
      });
    }
    if (body.op === "page") {
      const { sessionId, runId } = body;
      if (
        typeof sessionId !== "string" ||
        typeof runId !== "string" ||
        !MACHINE_SESSION_ID.test(sessionId) ||
        !WORKFLOW_RUN_ID.test(runId)
      ) {
        return json({ error: "Not a run" }, 400);
      }
      const parts = await workflowParts(sessionId, runId, Date.now());
      if (!parts) return json({ error: "No such run" }, 404);
      return json({
        v: WORKFLOWS_V,
        run: clipRunForHub(parts.run),
        detail: clipDetailForHub(parts.detail),
        session: { id: parts.session.id, exists: true },
      });
    }
    return json({ error: "Unknown op" }, 400);
  } catch (error) {
    console.error("[runs] workflows", error);
    return json({ error: "Could not read the workflows" }, 500);
  }
}
