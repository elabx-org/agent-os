import fs from "fs";
import { NextRequest } from "next/server";
import { POST as createSession } from "@/app/api/sessions/route";
import { getProject } from "@/lib/projects";
import { outsideGuard, outsideJson } from "@/lib/outside-chats-guard";
import {
  listOutsideChats,
  openIds,
  outsideChat,
  ownerOf,
  previewOutsideChat,
} from "@/lib/outside-chats";
import {
  BRING_IN_WORDS,
  CLAUDE_SESSION_ID,
  cleanTitle,
  type BringInRefusal,
} from "@/lib/outside-chats-types";
import { projectMapper } from "@/lib/usage/server";

export const dynamic = "force-dynamic";

// GET /api/sessions/outside - the Claude Code conversations on this server
// that no AgentOS session owns, newest first (OutsideList): folder, title,
// last activity, message count, size, matching project. Titles and counts
// only. ?preview=<claude session id>: its first and last few messages
// (OutsidePreview). The owner's page only. Labs' bringIn
export async function GET(request: Request) {
  const refuse = outsideGuard(request, "read");
  if (refuse) return refuse;
  const preview = new URL(request.url).searchParams.get("preview");
  try {
    if (preview !== null) {
      if (!CLAUDE_SESSION_ID.test(preview)) return refusal("bad_request", 400);
      if (ownerOf(preview)) return refusal("owned", 409);
      const answer = previewOutsideChat(preview);
      return answer ? outsideJson(answer) : refusal("gone", 404);
    }
    return outsideJson(listOutsideChats());
  } catch (error) {
    console.error("[outside]", error);
    return outsideJson(
      { error: "Couldn't read the chats on this server" },
      500
    );
  }
}

function refusal(
  code: BringInRefusal,
  status: number,
  extra: Record<string, unknown> = {}
) {
  return outsideJson({ error: BRING_IN_WORDS[code], code, ...extra }, status);
}

// One bring-in of a conversation at a time
const shared = globalThis as unknown as { __agentosBringingIn?: Set<string> };
const inFlight = () => (shared.__agentosBringingIn ??= new Set());

// POST /api/sessions/outside {claudeSessionId, projectId?} - brings one in:
// a new AgentOS session in its folder that resumes it (claude_session_id,
// so it starts with --resume <id> like any session AgentOS reopens),
// named from its title, in the chosen or matching project. Made by POST
// /api/sessions itself, with every check that applies there. It asks
// before acting (autoApprove false: a project's Full access default is
// not taken). The transcript is never moved, changed or removed.
// Refused: gone, folder gone, already owned (with that session), open in
// a terminal. The owner's proof only. Labs' bringIn
export async function POST(request: Request) {
  const refuse = outsideGuard(request, "owner");
  if (refuse) return refuse;
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return refusal("bad_request", 400);
    body = parsed as Record<string, unknown>;
  } catch {
    return refusal("bad_request", 400);
  }
  const id = body.claudeSessionId;
  if (typeof id !== "string" || !CLAUDE_SESSION_ID.test(id))
    return refusal("bad_request", 400);
  const projectId = body.projectId;
  if (projectId != null && typeof projectId !== "string")
    return refusal("bad_request", 400);

  if (inFlight().has(id)) return refusal("busy", 409);
  inFlight().add(id);
  try {
    const owner = ownerOf(id);
    if (owner)
      return refusal("owned", 409, {
        sessionId: owner.id,
        sessionName: owner.name,
      });
    const one = outsideChat(id);
    if (!one) return refusal("gone", 404);
    const { cwd, title } = one.summary;
    let folder = false;
    try {
      folder = fs.statSync(cwd).isDirectory();
    } catch {
      folder = false;
    }
    if (!folder) return refusal("no_folder", 409, { cwd });
    if (openIds().has(id)) return refusal("open", 409);

    let project: string = "uncategorized";
    if (projectId) {
      const picked = getProject(projectId);
      if (!picked) return refusal("bad_project", 400);
      project = picked.id;
    } else {
      project = projectMapper()(cwd, id).projectId ?? "uncategorized";
    }

    // POST /api/sessions as the owner's page called it
    const headers = new Headers(request.headers);
    headers.set("content-type", "application/json");
    headers.delete("content-length");
    const created = await createSession(
      new NextRequest(new URL("/api/sessions", request.url), {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: cleanTitle(title, 60),
          workingDirectory: cwd,
          projectId: project,
          claudeSessionId: id,
          agentType: "claude",
          autoApprove: false,
        }),
      })
    );
    return created;
  } catch (error) {
    console.error("[outside] bringing in:", error);
    return outsideJson({ error: "Couldn't bring that chat in" }, 500);
  } finally {
    inFlight().delete(id);
  }
}
