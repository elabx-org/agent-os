import { readCommandLog } from "@/lib/commands/machine";
import { CHUNK_MAX, CMD_ID } from "@/lib/commands/types";
import { jobFailed, jobJson, notFromHub } from "@/lib/jobs/inbox";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ job: string }> };

const OFFSET = /^\d{1,13}$/;

// GET /api/link/inbox/job/[job]/log?from=<offset>&max=<bytes> - a command
// run's output from that offset on, at most max bytes, for the hub to add to
// its own copy. The log only grows, so an offset always means the same bytes.
// 416 when from is past its end
export async function GET(request: Request, { params }: Context) {
  const no = notFromHub(request);
  if (no) return no;
  const id = (await params).job;
  const url = new URL(request.url);
  const fromText = url.searchParams.get("from") ?? "";
  const maxText = url.searchParams.get("max") ?? "";
  if (!CMD_ID.test(id) || !OFFSET.test(fromText) || !OFFSET.test(maxText)) {
    return jobJson({ error: "Not that" }, 400);
  }
  const from = Number(fromText);
  const max = Number(maxText);
  if (from >= 2 ** 40 || max < 1 || max > CHUNK_MAX) {
    return jobJson({ error: "Not that" }, 400);
  }
  try {
    const range = await readCommandLog(id, from, max);
    if (!range.ok) {
      return jobJson(
        { error: range.status === 416 ? "Past the end" : "No such run" },
        range.status
      );
    }
    return new Response(new Uint8Array(range.bytes), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return jobFailed(error, "log");
  }
}
