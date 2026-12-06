import { NextResponse } from "next/server";
import { isAgentOrigin } from "@/lib/agent-origin";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import { listMachines } from "@/lib/link/store";
import { ownerOnly } from "@/lib/owner-only";
import { answerAsk, asksView, revokeGrant } from "@/lib/sim/chat-grants";
import { realGrantDeps } from "@/lib/sim/chat-grants-real";
import { CHAT_SESSION_RE } from "@/lib/sim/chat-types";
import { hubChatsMachines, hubSimOn } from "@/lib/sim/hub-word";
import { readBody } from "@/lib/sim/http";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };
const answer = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: noStore });

const MACHINE_ID = /^m_[0-9a-f]{12}$/;
const ASK_ID = /^ask_[0-9a-f]{12}$/;

// POST /api/sim/asks {op, ...} - which simulator each chat may use, for the
// owner's own page (lib/sim/chat-grants.ts): "list" (the chats waiting for
// an answer, and what each may use now), "answer" {ask, choice: "temp"
// with type | "device" with udid and name | "no"}, and "revoke" {session,
// machineId} (Stop). The owner's page only: never a chat, never another
// machine; 404 with Labs' iOS Simulator off or on a linked Mac
export async function POST(request: Request) {
  if (isMachineMode() || !hubSimOn())
    return answer({ error: "not_found" }, 404);
  if (fromMachine(request) || isAgentOrigin(request))
    return answer(
      {
        error: "user_only",
        text: "Only the owner says which simulator a chat may use, from their own screen.",
      },
      403
    );
  const owner = ownerOnly(request);
  if (owner) {
    owner.headers.set("Cache-Control", "no-store");
    return owner;
  }
  const read = await readBody(request);
  if ("no" in read) return read.no;
  const b = read.body;
  try {
    const deps = realGrantDeps();
    switch (b.op) {
      case "list": {
        const allowed = listMachines()
          .filter((m) => m.status === "approved" && m.agents === 1)
          .map((m) => m.id);
        return answer(asksView(deps, hubChatsMachines(allowed)));
      }
      case "answer": {
        if (typeof b.ask !== "string" || !ASK_ID.test(b.ask))
          return answer({ error: "bad_request" }, 400);
        const r = await answerAsk(b, deps);
        return answer(r.body, r.status);
      }
      case "revoke": {
        if (
          typeof b.session !== "string" ||
          !CHAT_SESSION_RE.test(b.session) ||
          typeof b.machineId !== "string" ||
          !MACHINE_ID.test(b.machineId)
        )
          return answer({ error: "bad_request" }, 400);
        const r = await revokeGrant(b.session, b.machineId, deps);
        return answer(r.body, r.status);
      }
      default:
        return answer({ error: "bad_request" }, 400);
    }
  } catch (error) {
    console.error("[sim] asks:", error);
    return answer({ error: "It didn't work. Try again.", code: "failed" }, 500);
  }
}
