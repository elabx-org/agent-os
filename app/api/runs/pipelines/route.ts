import { isAgentOrigin } from "@/lib/agent-origin";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import { ownerOnly } from "@/lib/owner-only";
import { answer, readBody, refusedAnswer } from "@/lib/pipelines/guard";
import { machineOp, pipelinesHere } from "@/lib/pipelines/machine";
import { BODY_MAX } from "@/lib/pipelines/types";

export const dynamic = "force-dynamic";

// POST /api/runs/pipelines {op, ...} - on a linked machine only: its own
// projects' pipelines, for the owner's page on the hub reading and writing
// through its relay (/m/<id>/api/runs/pipelines). {op:"projects"} |
// {op:"list", project} | {op:"one", project, file} | {op:"approve",
// project, file, hash, text?} | {op:"save", project, def, file?, baseHash?}.
// Approvals live here, written only by this route. POST so the browser's
// Origin travels and requireUser holds on both sides. Refused to another
// machine's session and to any agent first; then only with this machine's
// own Labs Runs and Pipelines on; then only with the owner's fresh proof
export async function POST(request: Request) {
  if (fromMachine(request) || isAgentOrigin(request)) {
    return answer({ error: "user_only" }, 403);
  }
  if (!isMachineMode()) return answer({ error: "not_found" }, 404);
  if (!pipelinesHere()) {
    return answer({ error: "not_found", off: true }, 404);
  }
  const refused = ownerOnly(request);
  if (refused) {
    refused.headers.set("Cache-Control", "no-store");
    return refused;
  }
  const read = await readBody(request, BODY_MAX);
  if ("no" in read) return read.no;
  try {
    return answer(machineOp(read.body));
  } catch (error) {
    return refusedAnswer(error);
  }
}
