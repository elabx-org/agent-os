import { NextRequest, NextResponse } from "next/server";
import {
  isGitRepo,
  expandPath,
  fetchRemote,
} from "@/lib/git-status";
import { forgetBranchInfo } from "@/lib/git-branch-info";
import { ownerDoor, repoPaths } from "@/lib/owner-doors-http";

/**
 * POST /api/git/fetch
 * Lightweight fetch from remote (read-only — only updates remote tracking branches)
 */
async function handlePost(request: NextRequest) {
  try {
    const body = await request.json();
    const { path: rawPath } = body as { path: string };

    if (!rawPath) {
      return NextResponse.json({ error: "Path is required" }, { status: 400 });
    }

    const path = expandPath(rawPath);

    if (!isGitRepo(path)) {
      return NextResponse.json(
        { error: "Not a git repository" },
        { status: 400 }
      );
    }

    fetchRemote(path);

    forgetBranchInfo(path);
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to fetch" },
      { status: 500 }
    );
  }
}

// Labs' owner-only terminal and files (lib/owner-doors.ts)
export const POST = ownerDoor(handlePost, repoPaths);
