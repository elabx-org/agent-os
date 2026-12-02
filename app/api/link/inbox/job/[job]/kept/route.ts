import { removeKeptHere } from "@/lib/commands/machine";
import { CMD_ID } from "@/lib/commands/types";
import { jobFailed, jobJson, notFromHub } from "@/lib/jobs/inbox";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ job: string }> };

// DELETE /api/link/inbox/job/[job]/kept - the user removed a command run's
// kept files: they go from this machine now. Also when already gone. Only
// the hub, through the link
export async function DELETE(request: Request, { params }: Context) {
  const no = notFromHub(request);
  if (no) return no;
  const id = (await params).job;
  if (!CMD_ID.test(id)) return jobJson({ error: "Not that" }, 400);
  try {
    return (await removeKeptHere(id))
      ? jobJson({ ok: true })
      : jobJson({ error: "They couldn't be removed" }, 500);
  } catch (error) {
    return jobFailed(error, "kept");
  }
}
