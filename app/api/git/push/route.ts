import { NextRequest, NextResponse } from "next/server";
import {
  push,
  isGitRepo,
  hasUpstream,
  getRemoteUrl,
  getGitStatus,
  expandPath,
} from "@/lib/git-status";
import { forgetBranchInfo } from "@/lib/git-branch-info";
import { ownerDoor, repoPaths } from "@/lib/owner-doors-http";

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

    // Check if remote exists
    const remoteUrl = getRemoteUrl(path);
    if (!remoteUrl) {
      return NextResponse.json(
        { error: "No remote origin configured" },
        { status: 400 }
      );
    }

    // Check if there are commits to push (a branch with no upstream
    // has never been pushed, so it always goes)
    const needsUpstream = !hasUpstream(path);
    const status = getGitStatus(path);
    if (!needsUpstream && status.ahead === 0) {
      return NextResponse.json({
        success: true,
        message: "Already up to date",
        pushed: false,
      });
    }

    // Push (set upstream if needed)
    const output = push(path, needsUpstream);
    forgetBranchInfo(path);

    return NextResponse.json({
      success: true,
      output,
      pushed: true,
      setUpstream: needsUpstream,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to push" },
      { status: 500 }
    );
  }
}

// Labs' owner-only terminal and files (lib/owner-doors.ts)
export const POST = ownerDoor(handlePost, repoPaths);
