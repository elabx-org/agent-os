import { NextRequest, NextResponse } from "next/server";
import { isDefaultJobRule, parseJobRule } from "@/lib/jobs/types";
import { requireUser } from "@/lib/user-proof";
import {
  getProjectWithDevServers,
  updateProject,
  deleteProject,
  toggleProjectExpanded,
  getProject,
  setProjectPlacement,
} from "@/lib/projects";
import {
  parseProjectHooks,
  syncInstructionsFile,
} from "@/lib/project-context";
import { ownerApproved } from "@/lib/owner-approval/gate";
import { projectPatchAsk } from "@/lib/owner-approval/raise";
import {
  AccountError,
  accountsOn,
  setProjectAccount,
  storedProjectAccount,
} from "@/lib/ai-accounts/server";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// GET /api/projects/[id] - Get a single project with dev servers
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const project = getProjectWithDevServers(id);

    if (!project) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }

    return NextResponse.json({ project });
  } catch (error) {
    console.error("Error getting project:", error);
    return NextResponse.json(
      { error: "Failed to get project" },
      { status: 500 }
    );
  }
}

// PATCH /api/projects/[id] - Update a project
async function handlePatch(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const body = await request.json();
    const {
      name,
      workingDirectory,
      agentType,
      defaultModel,
      initialPrompt,
      expanded,
      gitSyncInterval,
      instructions,
      hooks,
      pinned,
      groupName,
      jobRule,
      aiAccount,
    } = body;

    if (
      groupName !== undefined &&
      groupName !== null &&
      (typeof groupName !== "string" || groupName.trim().length > 40)
    ) {
      return NextResponse.json(
        { error: "groupName must be a string of at most 40 characters" },
        { status: 400 }
      );
    }

    // When its chats send work to another machine is the user's to say: a
    // session can't loosen "ask me first" for itself
    const rule = jobRule === undefined ? null : parseJobRule(jobRule);
    const ruleChanged =
      !!rule &&
      JSON.stringify(rule) !==
        JSON.stringify(parseJobRule(getProject(id)?.job_rule));
    if (ruleChanged) {
      const proof = requireUser(request);
      if (!proof.ok) {
        return NextResponse.json(
          { error: "user_only", reason: proof.reason },
          { status: 403 }
        );
      }
    }

    // What runs in every Claude chat of the project is the user's to say:
    // a session can't give itself commands that run on its own events
    const hooksChanged =
      hooks !== undefined &&
      JSON.stringify(parseProjectHooks(hooks)) !==
        JSON.stringify(parseProjectHooks(getProject(id)?.hooks ?? null));
    if (hooksChanged) {
      const proof = requireUser(request);
      if (!proof.ok) {
        return NextResponse.json(
          { error: "user_only", reason: proof.reason },
          { status: 403 }
        );
      }
    }

    // Which AI account new chats in the project start on (Labs' accounts)
    // is the user's to say, as the job rule is; choosing one is no raise,
    // so it never asks the phone. Flag off: not read at all
    const accountAsked = aiAccount !== undefined && accountsOn();
    if (
      accountAsked &&
      aiAccount !== null &&
      (typeof aiAccount !== "string" || aiAccount.length > 64)
    ) {
      return NextResponse.json({ error: "Unknown account" }, { status: 400 });
    }
    const accountWanted: string | null = accountAsked && aiAccount ? aiAccount : null;
    const accountChanged =
      accountAsked && accountWanted !== storedProjectAccount(id);
    if (accountChanged) {
      const proof = requireUser(request);
      if (!proof.ok) {
        return NextResponse.json(
          { error: "user_only", reason: proof.reason },
          { status: 403 }
        );
      }
      try {
        setProjectAccount(id, accountWanted);
      } catch (error) {
        if (error instanceof AccountError) {
          return NextResponse.json(
            { error: error.message },
            { status: error.status }
          );
        }
        throw error;
      }
    }

    if (hooksChanged) {
      const list = parseProjectHooks(hooks);
      const { getDb } = await import("@/lib/db");
      getDb()
        .prepare(
          "UPDATE projects SET hooks = ?, updated_at = datetime('now') WHERE id = ? AND is_uncategorized = 0"
        )
        .run(list.length ? JSON.stringify(list) : null, id);
    }

    if (instructions !== undefined) {
      const { getDb } = await import("@/lib/db");
      getDb()
        .prepare(
          "UPDATE projects SET instructions = ?, updated_at = datetime('now') WHERE id = ? AND is_uncategorized = 0"
        )
        .run(
          typeof instructions === "string" && instructions.trim()
            ? instructions.trim()
            : null,
          id
        );
      syncInstructionsFile(getProject(id));
    }

    // When its chats send work to another machine (Project settings)
    if (rule && ruleChanged) {
      const { getDb } = await import("@/lib/db");
      getDb()
        .prepare(
          "UPDATE projects SET job_rule = ?, updated_at = datetime('now') WHERE id = ? AND is_uncategorized = 0"
        )
        .run(isDefaultJobRule(rule) ? null : JSON.stringify(rule), id);
    }

    // Handle expanded toggle separately
    if (typeof expanded === "boolean") {
      toggleProjectExpanded(id, expanded);
    }

    // Handle git sync interval update
    if (typeof gitSyncInterval === "number") {
      const { getDb } = await import("@/lib/db");
      const db = getDb();
      db.prepare("UPDATE projects SET git_sync_interval = ? WHERE id = ?")
        .run(gitSyncInterval, id);
    }

    // The Projects page's Pinned and groups (Uncategorized stays put)
    if (typeof pinned === "boolean" || groupName !== undefined) {
      setProjectPlacement(id, {
        pinned: typeof pinned === "boolean" ? pinned : undefined,
        groupName:
          groupName === undefined ? undefined : groupName?.trim() || null,
      });
    }

    // Update other fields if provided
    if (
      name ||
      workingDirectory ||
      agentType ||
      defaultModel ||
      initialPrompt !== undefined
    ) {
      const project = updateProject(id, {
        name,
        working_directory: workingDirectory,
        agent_type: agentType,
        default_model: defaultModel,
        initial_prompt: initialPrompt,
      });

      if (!project) {
        return NextResponse.json(
          { error: "Project not found or cannot be modified" },
          { status: 404 }
        );
      }
    }

    const updated = getProjectWithDevServers(id);
    return NextResponse.json({ project: updated });
  } catch (error) {
    console.error("Error updating project:", error);
    return NextResponse.json(
      { error: "Failed to update project" },
      { status: 500 }
    );
  }
}

// DELETE /api/projects/[id] - Delete a project (its sessions move to
// Uncategorized). The user's alone: no session may remove a project
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  const proof = requireUser(request);
  if (!proof.ok) {
    return NextResponse.json(
      { error: "user_only", reason: proof.reason },
      { status: 403 }
    );
  }
  try {
    const { id } = await params;
    const deleted = deleteProject(id);

    if (!deleted) {
      return NextResponse.json(
        { error: "Project not found or cannot be deleted" },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Error deleting project:", error);
    return NextResponse.json(
      { error: "Failed to delete project" },
      { status: 500 }
    );
  }
}

export const PATCH = ownerApproved(handlePatch, { action: projectPatchAsk });
