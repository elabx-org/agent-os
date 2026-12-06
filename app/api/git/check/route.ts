import { NextRequest, NextResponse } from "next/server";
import {
  isGitRepo,
  getBranches,
  getDefaultBranch,
  getCurrentBranch,
} from "@/lib/git";
import { expandPath } from "@/lib/git-status";
import { ownerDoor, repoPaths } from "@/lib/owner-doors-http";

/**
 * POST /api/git/check
 * Check if a path is a git repository and return branch info
 */
async function handlePost(request: NextRequest) {
  try {
    const body = await request.json();
    const { path: rawPath } = body;

    if (!rawPath) {
      return NextResponse.json({ error: "Path is required" }, { status: 400 });
    }

    const dirPath = expandPath(rawPath);

    // Check if it's a git repo
    const isRepo = await isGitRepo(dirPath);

    if (!isRepo) {
      return NextResponse.json({
        isGitRepo: false,
        branches: [],
        defaultBranch: null,
        currentBranch: null,
      });
    }

    // Get branch info
    const [branches, defaultBranch, currentBranch] = await Promise.all([
      getBranches(dirPath),
      getDefaultBranch(dirPath),
      getCurrentBranch(dirPath),
    ]);

    return NextResponse.json({
      isGitRepo: true,
      branches,
      defaultBranch,
      currentBranch,
    });
  } catch (error) {
    console.error("Error checking git repo:", error);
    return NextResponse.json(
      { error: "Failed to check git repository" },
      { status: 500 }
    );
  }
}

// Labs' owner-only terminal and files (lib/owner-doors.ts)
export const POST = ownerDoor(handlePost, repoPaths);
