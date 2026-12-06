import { NextRequest, NextResponse } from "next/server";
import { getProjectRepositories, getProject } from "@/lib/projects";
import { getMultiRepoGitStatus } from "@/lib/multi-repo-git";
import { expandPath } from "@/lib/git-status";
import { ownerDoor, type DoorPaths } from "@/lib/owner-doors-http";

// GET /api/git/multi-status - Get aggregated git status for a project's repositories
async function handleGet(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get("projectId");
    const fallbackPath = searchParams.get("fallbackPath");

    if (!projectId && !fallbackPath) {
      return NextResponse.json(
        { error: "Either projectId or fallbackPath is required" },
        { status: 400 }
      );
    }

    let repositories: ReturnType<typeof getProjectRepositories> = [];

    if (projectId) {
      const project = getProject(projectId);
      if (!project) {
        return NextResponse.json(
          { error: "Project not found" },
          { status: 404 }
        );
      }
      repositories = getProjectRepositories(projectId);
    }

    // Get aggregated status
    const expandedFallback = fallbackPath
      ? expandPath(fallbackPath)
      : undefined;
    const status = getMultiRepoGitStatus(repositories, expandedFallback);

    return NextResponse.json(status);
  } catch (error) {
    console.error("Error fetching multi-repo git status:", error);
    return NextResponse.json(
      { error: "Failed to fetch git status" },
      { status: 500 }
    );
  }
}

/** The folders it reads: the fallback, and the project's own and its repositories */
function multiStatusPaths(request: NextRequest): DoorPaths {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("projectId");
  const fallbackPath = searchParams.get("fallbackPath");
  const paths: DoorPaths = fallbackPath ? [fallbackPath] : [];
  if (projectId) {
    const project = getProject(projectId);
    if (!project) return [null];
    paths.push(project.working_directory);
    for (const repo of getProjectRepositories(projectId)) paths.push(repo.path);
  }
  return paths;
}

// Labs' owner-only terminal and files (lib/owner-doors.ts)
export const GET = ownerDoor(handleGet, multiStatusPaths);
