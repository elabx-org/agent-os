import { jobFailed, jobJson, notFromHub } from "@/lib/jobs/inbox";
import { endSpace, spaceState } from "@/lib/pipelines/space";
import { PL_ID } from "@/lib/pipelines/types";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

// GET /api/link/inbox/job/pipeline/[id] - whether this machine still holds
// a pipeline run's copy of the code: { v: 1, state, until }. The hub only,
// through the link. No Labs check, so the hub can always clear up
export async function GET(request: Request, { params }: Context) {
  const no = notFromHub(request);
  if (no) return no;
  const id = (await params).id;
  if (!PL_ID.test(id)) return jobJson({ error: "Not that" }, 400);
  return jobJson(spaceState(id));
}

// DELETE /api/link/inbox/job/pipeline/[id]?keep=1|0 - the run ended: its
// copy goes (keep=0, it passed), or is kept a while to run again from a
// step (keep=1, it failed or was stopped). Answers { v: 1, state, until }
export async function DELETE(request: Request, { params }: Context) {
  const no = notFromHub(request);
  if (no) return no;
  const id = (await params).id;
  if (!PL_ID.test(id)) return jobJson({ error: "Not that" }, 400);
  const keep = new URL(request.url).searchParams.get("keep") === "1";
  try {
    return jobJson(await endSpace(id, keep));
  } catch (error) {
    return jobFailed(error, "pipeline copy");
  }
}
