import { NextResponse } from "next/server";
import { agentActorSessionId } from "@/lib/agent-actions";
import { isAgentOrigin } from "@/lib/agent-origin";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import { hubChatCall, NOT_HUB } from "@/lib/sim/chat-hub";
import { realChatHubDeps } from "@/lib/sim/chat-hub-real";
import { CHAT_SESSION_RE } from "@/lib/sim/chat-types";
import { hubSimWord } from "@/lib/sim/gate";
import { hubSimOn } from "@/lib/sim/hub-word";
import { readBody } from "@/lib/sim/http";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };
const answer = (body: unknown, status: number) =>
  NextResponse.json(body, { status, headers: noStore });

// POST /api/sim/chat {op, machine, device?, ...} - a chat on this server
// uses a linked Mac's iOS Simulator (the agent-os MCP tools). Only a chat
// here, by its own actor; never the owner's page, never a session on a
// linked machine. 404 as if it weren't there with Labs' iOS Simulator off.
// The Mac checks everything again (app/api/link/inbox/sim/[op])
export async function POST(request: Request) {
  if (isMachineMode())
    return hubSimWord()?.on === true
      ? answer({ error: NOT_HUB, code: "not_hub" }, 409)
      : answer({ error: "not_found" }, 404);
  if (!hubSimOn()) return answer({ error: "not_found" }, 404);
  if (fromMachine(request))
    return answer(
      {
        error: "Sessions on other machines can't use the simulator from here.",
        code: "from_machine",
      },
      403
    );
  if (
    !isAgentOrigin(request) ||
    request.headers.get("origin") !== null ||
    request.headers.get("sec-fetch-site") !== null
  )
    return answer(
      {
        error:
          "Only a chat's simulator tools use this. The owner uses the simulator panel.",
        code: "chat_only",
      },
      403
    );
  const session = agentActorSessionId(request);
  if (!session || !CHAT_SESSION_RE.test(session))
    return answer({ error: "Which session?" }, 403);
  const read = await readBody(request, 4096);
  if ("no" in read) return read.no;
  try {
    const r = await hubChatCall(session, read.body, realChatHubDeps());
    return answer(r.body, r.status);
  } catch (error) {
    console.error("[sim] chat call", error);
    return answer({ error: "It didn't work. Try again.", code: "failed" }, 500);
  }
}
