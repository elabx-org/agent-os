import { NextRequest, NextResponse } from "next/server";
import { isGitRepo, expandPath } from "@/lib/git-status";
import { checkGhCli, mergePR } from "@/lib/pr";
import { getFlags } from "@/lib/flags";
import { settlePrOwner } from "@/lib/settle";
import { ownerOnly } from "@/lib/owner-only";
import { ownerApproved } from "@/lib/owner-approval/gate";

interface RouteParams {
  params: Promise<{ number: string }>;
}

// POST /api/git/pr/[number]/merge - Merge a PR. The user's alone: only the
// PR view calls it (data/git/queries.ts useMergePR, as the user); no session
// tool, hook or job merges through here
async function handlePost(request: NextRequest, { params }: RouteParams) {
  const refused = ownerOnly(request);
  if (refused) return refused;
  try {
    const { number: numStr } = await params;
    const prNumber = parseInt(numStr, 10);
    if (isNaN(prNumber)) {
      return NextResponse.json(
        { error: "Invalid PR number" },
        { status: 400 }
      );
    }

    const body = await request.json();
    const { path, method = "squash" } = body as {
      path: string;
      method?: "merge" | "squash" | "rebase";
    };

    if (!path) {
      return NextResponse.json({ error: "Path is required" }, { status: 400 });
    }

    const validMethods = ["merge", "squash", "rebase"];
    if (!validMethods.includes(method)) {
      return NextResponse.json(
        { error: "Invalid merge method" },
        { status: 400 }
      );
    }

    const expanded = expandPath(path);
    if (!isGitRepo(expanded)) {
      return NextResponse.json(
        { error: "Not a git repository" },
        { status: 400 }
      );
    }

    if (!checkGhCli()) {
      return NextResponse.json(
        { error: "GitHub CLI not available" },
        { status: 400 }
      );
    }

    mergePR(expanded, prNumber, method);
    // M8: the session whose branch it was shows "merged"; it settles now
    // (the user merged it) when autoSettle is on and it is idle with
    // nothing queued
    const settle = getFlags().autoSettle;
    const settled = await settlePrOwner(expanded, prNumber, {
      settle,
    }).catch((error) => {
      console.error("Settle after merge failed:", error);
      return null;
    });
    return NextResponse.json({
      success: true,
      settledSessionId: settled?.id ?? null,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to merge PR",
      },
      { status: 500 }
    );
  }
}

export const POST = ownerApproved(handlePost);
