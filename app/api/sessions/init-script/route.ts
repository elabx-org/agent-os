import { NextRequest, NextResponse } from "next/server";
import {
  writeAccountShellScript,
  writeInitScript,
  writeShellScript,
} from "@/lib/init-script";
import { ownerDoor } from "@/lib/owner-doors-http";
import { getDb, queries, type Session } from "@/lib/db";
import { prepareAccountLaunch } from "@/lib/ai-accounts/server";

/**
 * The AI account a session's launch exports (Labs' accounts), looked up
 * here from its id: the page never names a folder itself
 */
function accountEnv(sessionId: unknown, agent: "claude" | "shell") {
  if (typeof sessionId !== "string" || !sessionId) return null;
  const session = queries.getSession(getDb()).get(sessionId) as
    | Session
    | undefined;
  if (!session || (session.agent_type || "claude") !== agent) return null;
  return prepareAccountLaunch(session);
}

// POST /api/sessions/init-script { agentCommand, cwd, sessionId } - writes
// the script tmux runs for a session and returns the command; { shell:
// true, cwd, sessionId } writes the one for a shell session. sessionId: the
// session it is for, whose AI account (if any) the script exports
async function handlePost(request: NextRequest) {
  try {
    const { agentCommand, cwd, shell, sessionId } = await request.json();

    // A shell session: the login shell, in its folder (an AI account's
    // sign-in terminal: Claude under that account first)
    if (shell === true && typeof cwd === "string" && cwd) {
      const signIn = accountEnv(sessionId, "shell");
      return NextResponse.json({
        command: signIn
          ? writeAccountShellScript(signIn, cwd)
          : writeShellScript(cwd),
      });
    }

    if (!agentCommand) {
      return NextResponse.json(
        { error: "agentCommand is required" },
        { status: 400 }
      );
    }

    // `cwd`: the session's folder, which the script goes into itself
    const command = writeInitScript(
      agentCommand,
      typeof cwd === "string" && cwd ? cwd : undefined,
      /^claude\s/.test(String(agentCommand))
        ? accountEnv(sessionId, "claude")
        : null
    );
    return NextResponse.json({
      scriptPath: command.slice("bash ".length),
      command,
    });
  } catch (error) {
    console.error("Error creating init script:", error);
    return NextResponse.json(
      { error: "Failed to create init script" },
      { status: 500 }
    );
  }
}

// Labs' owner-only terminal and files (lib/owner-doors.ts)
export const POST = ownerDoor(handlePost);
