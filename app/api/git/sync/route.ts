import { NextRequest, NextResponse } from "next/server";
import {
  isGitRepo,
  expandPath,
  getRemoteUrl,
  syncBranch,
} from "@/lib/git-status";
import { forgetBranchInfo } from "@/lib/git-branch-info";
import { ownerDoor, repoPaths } from "@/lib/owner-doors-http";

/**
 * POST /api/git/sync
 * Fetch from remote, pull changes, and push local commits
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

    const remoteUrl = getRemoteUrl(path);
    if (!remoteUrl) {
      return NextResponse.json(
        { error: "No remote origin configured" },
        { status: 400 }
      );
    }

    const result = syncBranch(path);

    forgetBranchInfo(path);
    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to sync" },
      { status: 500 }
    );
  }
}

// Labs' owner-only terminal and files (lib/owner-doors.ts)
export const POST = ownerDoor(handlePost, repoPaths);
