import { serverTimeZone } from "@/lib/automations/rules";
import { usageFailed, usageGuard, usageJson } from "@/lib/usage/guard";
import { usageAnswer } from "@/lib/usage/server";
import { validTimeZone } from "@/lib/usage/summary";
import { isUsageRange } from "@/lib/usage/types";

export const dynamic = "force-dynamic";

// GET /api/usage?range=today|7d|30d&tz=<IANA zone> - this server's Claude
// Code usage from its transcripts (UsageAnswer): totals, a series per day
// (per hour for today), projects, the 12-week grid of chats per day, and
// the limits as /api/claude-usage last read them. The owner's page or a
// chat on this server. Labs' Usage
export async function GET(request: Request) {
  const refuse = usageGuard(request, "read");
  if (refuse) return refuse;
  const url = new URL(request.url);
  const rawRange = url.searchParams.get("range") ?? "7d";
  if (!isUsageRange(rawRange))
    return usageJson({ error: "range is today, 7d or 30d" }, 400);
  const rawTz = url.searchParams.get("tz");
  const tz = rawTz === null ? serverTimeZone() : validTimeZone(rawTz);
  if (!tz) return usageJson({ error: "tz isn't a time zone" }, 400);
  try {
    return usageJson(usageAnswer(rawRange, tz));
  } catch (error) {
    return usageFailed(error);
  }
}
