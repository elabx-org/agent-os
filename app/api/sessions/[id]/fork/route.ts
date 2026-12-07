import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getDb, queries, type Session, type Message } from "@/lib/db";
import {
  announceFullAccess,
  grantFullAccess,
  requester,
} from "@/lib/permission-guard";
import { capForAgent, effectiveMode } from "@/lib/permission-mode";
import { ownerApproved } from "@/lib/owner-approval/gate";
import { carriedAccount, setSessionAccount } from "@/lib/ai-accounts/server";
import { pickedAccount } from "@/lib/ai-accounts/requests";
import { forkAsk } from "@/lib/owner-approval/raise";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST /api/sessions/[id]/fork - Fork a session
async function handlePost(request: NextRequest, { params }: RouteParams) {
  try {
    const { id: parentId } = await params;

    // Parse body if present, otherwise use empty object
    let body: { name?: string; aiAccount?: unknown } = {};
    try {
      body = await request.json();
    } catch {
      // No body provided, use defaults
    }
    const { name } = body;

    const db = getDb();

    // Get parent session
    const parent = queries.getSession(db).get(parentId) as Session | undefined;
    if (!parent) {
      return NextResponse.json(
        { error: "Parent session not found" },
        { status: 404 }
      );
    }

    // Labs' AI accounts: the fork keeps the parent's unless the owner picks
    const account = pickedAccount(request, body);
    if ("refuse" in account) return account.refuse;

    // Create new session
    const newId = randomUUID();
    // Full access carries over for the user only; an agent's fork gets the
    // capped mode (lib/permission-guard.ts)
    let mode = effectiveMode(parent);
    if (mode === "bypassPermissions") {
      const { grant, refuse } = grantFullAccess(request, requester(request), {
        targetSessionId: parentId,
        action: "spawn",
        detail: "Full access, forked",
      });
      if (refuse) return refuse;
      if (!grant) mode = capForAgent(mode);
    }
    const autoApprove = mode === "bypassPermissions";
    const newName = name || `${parent.name} (fork)`;
    const agentType = parent.agent_type || "claude";
    const tmuxName = `${agentType}-${newId}`;

    queries
      .createSession(db)
      .run(
        newId,
        newName,
        tmuxName,
        parent.working_directory,
        parentId,
        parent.model,
        parent.system_prompt,
        parent.group_path || "sessions",
        agentType,
        autoApprove ? 1 : 0,
        0,
        parent.project_id || "uncategorized"
      );
    const accountId = carriedAccount(parent, agentType, account.picked);
    if (accountId) setSessionAccount(newId, accountId);
    if (parent.permission_mode || mode !== effectiveMode(parent)) {
      queries
        .updateSessionPermissionMode(db)
        .run(mode, null, autoApprove ? 1 : 0, newId);
    }

    // NOTE: We do NOT copy claude_session_id here.
    // When the forked session is first attached, it will use --fork-session flag
    // with the parent's claude_session_id to create a new branched conversation.
    // The new session ID will be captured automatically.

    // Copy any local messages from parent (for logging purposes)
    const parentMessages = queries
      .getSessionMessages(db)
      .all(parentId) as Message[];
    for (const msg of parentMessages) {
      queries
        .createMessage(db)
        .run(newId, msg.role, msg.content, msg.duration_ms);
    }

    const session = queries.getSession(db).get(newId) as Session;
    if (autoApprove) announceFullAccess(session);

    return NextResponse.json(
      {
        session,
        messagesCopied: parentMessages.length,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("Error forking session:", error);
    return NextResponse.json(
      { error: "Failed to fork session" },
      { status: 500 }
    );
  }
}

export const POST = ownerApproved(handlePost, { action: forkAsk });
