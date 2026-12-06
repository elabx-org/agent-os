import { NextRequest, NextResponse } from "next/server";
import {
  unstageFile,
  unstageAll,
  isGitRepo,
  expandPath,
} from "@/lib/git-status";
import { ownerDoor, repoPaths } from "@/lib/owner-doors-http";

async function handlePost(request: NextRequest) {
  try {
    const body = await request.json();
    const { path: rawPath, files } = body as { path: string; files?: string[] };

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

    // Unstage specific files or all
    if (files && files.length > 0) {
      for (const file of files) {
        unstageFile(path, file);
      }
    } else {
      unstageAll(path);
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to unstage files",
      },
      { status: 500 }
    );
  }
}

// Labs' owner-only terminal and files (lib/owner-doors.ts)
export const POST = ownerDoor(handlePost, repoPaths);
