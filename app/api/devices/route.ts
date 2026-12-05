import type { IncomingMessage } from "http";
import { NextResponse } from "next/server";
import { authConfig, currentSession } from "@/lib/auth";
import { DevicesUnsaved, endDevices, listDevices } from "@/lib/devices";
import { isUserPageRequest, requireUser } from "@/lib/user-proof";
import type { DevicesResponse } from "@/lib/devices-types";
import { ownerApproved } from "@/lib/owner-approval/gate";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

/** The signed-in session of this request (it only reads the cookie) */
function sessionOf(request: Request) {
  return currentSession({
    headers: {
      cookie: request.headers.get("cookie") ?? "",
      "user-agent": request.headers.get("user-agent") ?? undefined,
    },
  } as IncomingMessage);
}

const refused = (reason: string) =>
  NextResponse.json(
    { error: "user_only", reason },
    { status: 403, headers: noStore }
  );

const unreadable = () =>
  NextResponse.json(
    { error: "AgentOS can't read its list of devices right now. Try again." },
    { status: 503, headers: noStore }
  );

// GET /api/devices - this account's signed-in devices, the one asking
// marked. The user's own page only (a same-origin GET carries no Origin,
// so the proof cookie and Sec-Fetch-Site stand in for requireUser)
export async function GET(request: Request) {
  if (!authConfig()) {
    const body: DevicesResponse = { enabled: false, devices: [] };
    return NextResponse.json(body, { headers: noStore });
  }
  if (!isUserPageRequest(request)) return refused("no_proof");
  const session = sessionOf(request);
  if (!session) return refused("no_session");
  const devices = listDevices(session.sub, session.did ?? null);
  if (!devices) return unreadable();
  const body: DevicesResponse = { enabled: true, devices };
  return NextResponse.json(body, { headers: noStore });
}

// POST /api/devices { end: id } signs one device out; { endOthers: true }
// signs out every device but this one. The user's alone
async function handlePost(request: Request) {
  if (!authConfig()) {
    return NextResponse.json(
      { error: "Sign-in isn't set up on this server" },
      { status: 404, headers: noStore }
    );
  }
  const proof = requireUser(request);
  if (!proof.ok) return refused(proof.reason);
  const session = sessionOf(request);
  if (!session) return refused("no_session");
  const body = (await request.json().catch(() => ({}))) as {
    end?: unknown;
    endOthers?: unknown;
  };
  const current = session.did ?? null;
  let which: ((row: { id: string }) => boolean) | null = null;
  if (typeof body.end === "string" && body.end) {
    const id = body.end;
    which = (row) => row.id === id;
  } else if (body.endOthers === true) {
    which = (row) => row.id !== current;
  }
  if (!which) {
    return NextResponse.json(
      { error: "Which device?" },
      { status: 400, headers: noStore }
    );
  }
  try {
    const ended = endDevices(session.sub, which);
    return NextResponse.json({ ended }, { headers: noStore });
  } catch (error) {
    if (!(error instanceof DevicesUnsaved)) throw error;
    console.error("[devices]", error.cause);
    return NextResponse.json(
      {
        error:
          "Signed out for now, but AgentOS couldn't save it, so it may come back after a restart. Try again.",
      },
      { status: 500, headers: noStore }
    );
  }
}

export const POST = ownerApproved(handlePost);
