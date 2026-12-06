import { NextRequest, NextResponse } from "next/server";
import { isGitRepo, expandPath } from "@/lib/git-status";
import {
  isGhReady,
  getCommitsSinceBase,
  generatePRTitle,
  generatePRBody,
  getPRForBranch,
  createPR,
  getCurrentBranch,
  getBaseBranch,
} from "@/lib/pr";
import { generatePRContent } from "@/lib/pr-generation";
import { ownerDoor, repoPaths } from "@/lib/owner-doors-http";

// GET /api/git/pr - Get PR status (fast - no AI generation)
// Use ?generate=true to also generate suggested title/body (slow - uses Claude CLI)
async function handleGet(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const path = searchParams.get("path");
  const shouldGenerate = searchParams.get("generate") === "true";

  if (!path) {
    return NextResponse.json({ error: "Path is required" }, { status: 400 });
  }

  const expanded = expandPath(path);

  if (!isGitRepo(expanded)) {
    return NextResponse.json(
      { error: "Not a git repository" },
      { status: 400 }
    );
  }

  if (!(await isGhReady())) {
    return NextResponse.json(
      {
        error:
          "GitHub CLI not installed or not authenticated. Run 'gh auth login' first.",
      },
      { status: 400 }
    );
  }

  try {
    const branch = getCurrentBranch(expanded);
    const baseBranch = getBaseBranch(expanded);

    // Check if on main/master (can't create PR from there)
    if (branch === "main" || branch === "master") {
      return NextResponse.json(
        { error: "Cannot create PR from main/master branch" },
        { status: 400 }
      );
    }

    // The branch's PR (open, else its latest), with its checks
    const existingPR = await getPRForBranch(expanded, branch);

    // Get commits for listing
    const commits = getCommitsSinceBase(expanded, baseBranch);

    // Only generate suggested content if explicitly requested (for PR creation flow)
    let suggestedTitle: string | undefined;
    let suggestedBody: string | undefined;

    if (shouldGenerate) {
      try {
        const generated = await generatePRContent(expanded, baseBranch);
        suggestedTitle = generated.title;
        suggestedBody = generated.description;
      } catch {
        // Fallback to simple heuristic
        suggestedTitle = generatePRTitle(commits, branch);
        suggestedBody = generatePRBody(commits);
      }
    }

    return NextResponse.json({
      branch,
      baseBranch,
      existingPR,
      commits: commits.map((c) => ({ hash: c.hash, subject: c.subject })),
      ...(suggestedTitle && { suggestedTitle }),
      ...(suggestedBody && { suggestedBody }),
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to get PR info",
      },
      { status: 500 }
    );
  }
}

// POST /api/git/pr - Create a new PR
async function handlePost(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      path,
      title,
      description,
      baseBranch: customBase,
    } = body as {
      path: string;
      title: string;
      description: string;
      baseBranch?: string;
    };

    if (!path) {
      return NextResponse.json({ error: "Path is required" }, { status: 400 });
    }

    if (!title) {
      return NextResponse.json({ error: "Title is required" }, { status: 400 });
    }

    const expanded = expandPath(path);

    if (!isGitRepo(expanded)) {
      return NextResponse.json(
        { error: "Not a git repository" },
        { status: 400 }
      );
    }

    if (!(await isGhReady())) {
      return NextResponse.json(
        { error: "GitHub CLI not installed or not authenticated" },
        { status: 400 }
      );
    }

    const branch = getCurrentBranch(expanded);
    const baseBranch = customBase || getBaseBranch(expanded);

    // Check if on main/master
    if (branch === "main" || branch === "master") {
      return NextResponse.json(
        { error: "Cannot create PR from main/master branch" },
        { status: 400 }
      );
    }

    // Check if PR already exists
    const existingPR = await getPRForBranch(expanded, branch);
    if (existingPR?.state === "open") {
      return NextResponse.json(
        { error: "PR already exists for this branch", pr: existingPR },
        { status: 409 }
      );
    }

    // Create the PR
    const pr = await createPR(
      expanded,
      branch,
      baseBranch,
      title,
      description || ""
    );

    return NextResponse.json({ pr }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json(
      { error: `Failed to create PR: ${message}` },
      { status: 500 }
    );
  }
}

// Labs' owner-only terminal and files (lib/owner-doors.ts)
export const GET = ownerDoor(handleGet, repoPaths);
export const POST = ownerDoor(handlePost, repoPaths);
