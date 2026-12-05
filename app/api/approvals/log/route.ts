import { NextResponse } from "next/server";
import { readGuard } from "@/lib/attention/http";
import { getDb } from "@/lib/db";
import { getFlag } from "@/lib/flags";
import { ACTION_NAMES } from "@/lib/owner-approval/actions";
import {
  approvalCounts,
  latestApprovals,
  type ApprovalOutcome,
} from "@/lib/owner-approval/log";
import { notOverLink } from "@/lib/pulls/guard";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface ApprovalLogView {
  rows: {
    id: number;
    at: number;
    kind: string;
    summary: string;
    device: string | null;
    outcome: ApprovalOutcome;
    keyId: string | null;
  }[];
  /** The last 7 days, most first */
  counts: { kind: string; name: string; count: number }[];
}

// GET /api/approvals/log?limit=20 - phone approval's log (Labs'
// phoneApprovalLog): the newest owner-only changes that will ask for the
// owner's phone, and how many of each kind in the last 7 days; with Labs'
// phoneApproval also each step of an approval, keys added and removed. The
// owner's own page only: never a chat, a linked machine or anything over
// the link. 404 while both flags are off
export async function GET(request: Request) {
  let on = false;
  try {
    on = getFlag("phoneApprovalLog") || getFlag("phoneApproval");
  } catch {
    on = false;
  }
  if (!on)
    return NextResponse.json(
      { error: "not_found" },
      { status: 404, headers: noStore }
    );
  const viaLink = notOverLink(request);
  if (viaLink) return viaLink;
  const refused = readGuard(request);
  if (refused) {
    refused.headers.set("Cache-Control", "no-store");
    return refused;
  }
  const limit = Number(new URL(request.url).searchParams.get("limit") ?? 20);
  try {
    const db = getDb();
    const body: ApprovalLogView = {
      rows: latestApprovals(db, Number.isFinite(limit) ? limit : 20),
      counts: approvalCounts(db, Date.now() - WEEK_MS).map((c) => ({
        ...c,
        name: ACTION_NAMES[c.kind],
      })),
    };
    return NextResponse.json(body, { headers: noStore });
  } catch (error) {
    console.error("[approvals]", error);
    return NextResponse.json(
      { error: "Couldn't read the log" },
      { status: 500, headers: noStore }
    );
  }
}
