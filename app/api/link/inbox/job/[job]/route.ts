import { CMD_ID } from "@/lib/commands/types";
import { commandReport, stopCommand } from "@/lib/commands/machine";
import { anyJobId, jobFailed, jobJson, notFromHub } from "@/lib/jobs/inbox";
import { jobReport, stopJob } from "@/lib/jobs/runner";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ job: string }> };

// GET /api/link/inbox/job/[job] - how the job is doing (JobReport), or a
// command run (CommandReport, a superset)
export async function GET(request: Request, { params }: Context) {
  const no = notFromHub(request);
  if (no) return no;
  const id = anyJobId((await params).job);
  try {
    const report = !id
      ? null
      : CMD_ID.test(id)
        ? await commandReport(id)
        : await jobReport(id);
    return report ? jobJson(report) : jobJson({ error: "No such job" }, 404);
  } catch (error) {
    return jobFailed(error, "report");
  }
}

// DELETE /api/link/inbox/job/[job][?reason=switch_off] - stopped: its
// session and folder go. A command run's whole process group is stopped;
// the reason says why (a cancel unless the hub turned commands off)
export async function DELETE(request: Request, { params }: Context) {
  const no = notFromHub(request);
  if (no) return no;
  const id = anyJobId((await params).job);
  try {
    const reason =
      new URL(request.url).searchParams.get("reason") === "switch_off"
        ? "switch_off"
        : "cancelled";
    const stopped = !id
      ? false
      : CMD_ID.test(id)
        ? await stopCommand(id, reason)
        : await stopJob(id);
    return stopped
      ? jobJson({ ok: true })
      : jobJson({ error: "No such job" }, 404);
  } catch (error) {
    return jobFailed(error, "stop");
  }
}
