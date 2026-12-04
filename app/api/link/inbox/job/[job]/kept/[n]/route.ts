import { KEEP_CHUNK } from "@/lib/commands/keep";
import { readKeptRange } from "@/lib/commands/kept-store";
import { CMD_ID } from "@/lib/commands/types";
import { jobFailed, jobJson, notFromHub } from "@/lib/jobs/inbox";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ job: string; n: string }> };

const OFFSET = /^\d{1,13}$/;
const N = /^[0-9]$/;

const ERRORS = {
  404: "No such file",
  409: "It changed since it was kept",
  410: "Its time is up",
  416: "Past the end",
} as const;

// GET /api/link/inbox/job/[job]/kept/[n]?from=<offset>&max=<bytes> - a
// command run's kept file n from that offset, at most 1 MiB, for the hub to
// stream on to its user's download (it is never stored there). Only the
// hub, through the link. The file is read only from inside the kept folder,
// never through a link
export async function GET(request: Request, { params }: Context) {
  const no = notFromHub(request);
  if (no) return no;
  const { job: id, n: nText } = await params;
  const url = new URL(request.url);
  const fromText = url.searchParams.get("from") ?? "";
  const maxText = url.searchParams.get("max") ?? "";
  if (
    !CMD_ID.test(id) ||
    !N.test(nText) ||
    !OFFSET.test(fromText) ||
    !OFFSET.test(maxText)
  ) {
    return jobJson({ error: "Not that" }, 400);
  }
  const from = Number(fromText);
  const max = Number(maxText);
  if (from >= 2 ** 40 || max < 1 || max > KEEP_CHUNK) {
    return jobJson({ error: "Not that" }, 400);
  }
  try {
    const range = await readKeptRange(id, Number(nText), from, max);
    if (!range.ok)
      return jobJson({ error: ERRORS[range.status] }, range.status);
    return new Response(new Uint8Array(range.bytes), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Kept-Size": String(range.size),
      },
    });
  } catch (error) {
    return jobFailed(error, "kept");
  }
}
