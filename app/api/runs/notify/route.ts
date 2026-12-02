import { NextResponse } from "next/server";
import { isAgentOrigin } from "@/lib/agent-origin";
import { getFlag } from "@/lib/flags";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import {
  LONG_MS,
  readRunNotify,
  writeRunNotify,
  type RunNotify,
} from "@/lib/runs/notify";
import { isUserPageRequest, requireUser } from "@/lib/user-proof";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };
const BODY_MAX = 1024;
const answer = (s: RunNotify) =>
  NextResponse.json(
    { ...s, longMinutes: LONG_MS / 60_000 },
    { headers: noStore }
  );
const refuse = (body: Record<string, unknown>, status: number) =>
  NextResponse.json(body, { status, headers: noStore });
const off = () =>
  !getFlag("runs") || isMachineMode()
    ? NextResponse.json({ error: "not_found" }, { status: 404 })
    : null;

// GET /api/runs/notify - whether a run's end is told: { failed, long,
// longMinutes }. The user's page only
export async function GET(request: Request) {
  const no = off();
  if (no) return no;
  if (fromMachine(request) || isAgentOrigin(request)) {
    return refuse({ error: "user_only" }, 403);
  }
  if (!isUserPageRequest(request)) {
    return refuse({ error: "user_only", reason: "no_proof" }, 403);
  }
  return answer(readRunNotify());
}

// PUT /api/runs/notify { failed?, long? } - the two switches. The user's
// page only, with its fresh proof
export async function PUT(request: Request) {
  const no = off();
  if (no) return no;
  if (fromMachine(request) || isAgentOrigin(request)) {
    return refuse({ error: "user_only" }, 403);
  }
  const user = requireUser(request);
  if (!user.ok) return refuse({ error: "user_only", reason: user.reason }, 403);
  const text = await request.text().catch(() => "");
  if (text.length > BODY_MAX) return refuse({ error: "Too big" }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return refuse({ error: "Not that" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return refuse({ error: "Not that" }, 400);
  }
  const patch: Partial<RunNotify> = {};
  for (const [key, value] of Object.entries(body)) {
    if ((key !== "failed" && key !== "long") || typeof value !== "boolean") {
      return refuse({ error: "Not that" }, 400);
    }
    patch[key] = value;
  }
  try {
    return answer(writeRunNotify(patch));
  } catch (error) {
    console.error("[runs] notify settings:", error);
    return refuse({ error: "Couldn't save that" }, 500);
  }
}
