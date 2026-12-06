import { NextRequest, NextResponse } from "next/server";
import { getCommitDetail } from "@/lib/git-history";
import { expandPath } from "@/lib/git-status";
import { ownerDoor, repoPaths } from "@/lib/owner-doors-http";

interface RouteParams {
  params: Promise<{ hash: string }>;
}

async function handleGet(request: NextRequest, { params }: RouteParams) {
  try {
    const { hash } = await params;
    const searchParams = request.nextUrl.searchParams;
    const rawPath = searchParams.get("path");

    if (!rawPath) {
      return NextResponse.json(
        { error: "Missing path parameter" },
        { status: 400 }
      );
    }

    const path = expandPath(rawPath);
    const commit = getCommitDetail(path, hash);
    if (!commit) {
      return NextResponse.json({ error: "Commit not found" }, { status: 404 });
    }

    return NextResponse.json({ commit });
  } catch (error) {
    console.error("Error getting commit detail:", error);
    return NextResponse.json(
      { error: "Failed to get commit detail" },
      { status: 500 }
    );
  }
}

// Labs' owner-only terminal and files (lib/owner-doors.ts)
export const GET = ownerDoor(handleGet, repoPaths);
