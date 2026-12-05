import { usageFailed, usageGuard, usageJson } from "@/lib/usage/guard";
import { clearUsage, runUsagePass } from "@/lib/usage/server";
import type { RescanAnswer } from "@/lib/usage/types";

export const dynamic = "force-dynamic";

const BODY_MAX = 1024;

// POST /api/usage/rescan - { full?: true }. Reads what's new in the
// transcripts now, one pass within its budget (RescanAnswer); full: true
// first forgets everything read, so the passes after read it all again.
// The owner's page only. Labs' Usage
export async function POST(request: Request) {
  const refuse = usageGuard(request, "owner");
  if (refuse) return refuse;
  const text = await request.text();
  if (text.length > BODY_MAX) return usageJson({ error: "Too large" }, 413);
  let body: unknown = {};
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      return usageJson({ error: "Send JSON" }, 400);
    }
  }
  const full =
    !!body && typeof body === "object" && (body as { full?: unknown }).full;
  if (full !== undefined && full !== false && full !== true)
    return usageJson({ error: "full is true or false" }, 400);
  try {
    if (full === true) clearUsage();
    const pass = await runUsagePass();
    const answer: RescanAnswer = { ok: true, pass };
    return usageJson(answer);
  } catch (error) {
    return usageFailed(error);
  }
}
