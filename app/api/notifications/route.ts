import { NextRequest, NextResponse } from "next/server";
import {
  clearNotifications,
  listNotifications,
  markNotificationsRead,
} from "@/lib/push/history";
import { userOnly } from "@/lib/permission-guard";
import { requireUser } from "@/lib/user-proof";

const wantsQuiet = (request: NextRequest) =>
  new URL(request.url).searchParams.get("quiet") === "1";

// GET /api/notifications?since=<ms> - what needed you or happened lately,
// newest first, with the unread count. ?quiet=1 also lists what a snooze
// held back (the new look's Needs you); without it they are left out, so
// the Mac app's own alerts stay silent for a snoozed session
export async function GET(request: NextRequest) {
  const params = new URL(request.url).searchParams;
  const since = Number(params.get("since"));
  return NextResponse.json(
    listNotifications({
      since: Number.isFinite(since) ? since : undefined,
      quiet: wantsQuiet(request),
    })
  );
}

// POST /api/notifications - { read: ids | "all" } marks them read
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as {
    read?: unknown;
  } | null;
  const read = body?.read;
  const ids =
    read === "all"
      ? "all"
      : Array.isArray(read) && read.every((id) => typeof id === "string")
        ? (read as string[])
        : null;
  if (!ids) {
    return NextResponse.json(
      { error: 'Expected { read: ids or "all" }' },
      { status: 400 }
    );
  }
  markNotificationsRead(ids);
  return NextResponse.json(listNotifications({ quiet: wantsQuiet(request) }));
}

// DELETE /api/notifications - clears the history (Needs you → Clear
// history), returns the empty list. The user's alone: it holds "Full
// access switched on", which an agent mustn't be able to wipe
export async function DELETE(request: NextRequest) {
  const proof = requireUser(request);
  if (!proof.ok) return userOnly(proof.reason);
  clearNotifications();
  return NextResponse.json(listNotifications({ quiet: wantsQuiet(request) }));
}
