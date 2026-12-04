import {
  browserBody,
  browserFailed,
  browserJson,
  chatGuard,
} from "@/lib/browser/guard";
import { browserHub, chatWho } from "@/lib/browser/server";

export const dynamic = "force-dynamic";

// POST /api/browser/chat {op, ...} - a chat on this server drives its own
// browser (the agent-os MCP tools browser_*). Only a chat here, by its own
// actor; never the owner's page, never a session on a linked machine. 404
// as if it weren't there with Labs' Browser for chats off; 403 chats_off
// until the owner turns on Let chats use a browser
export async function POST(request: Request) {
  const guard = chatGuard(request);
  if ("refuse" in guard) return guard.refuse;
  const who = chatWho(guard.sessionId);
  if (!who) return browserJson({ error: "Which session?" }, 403);
  const read = await browserBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    const r = await browserHub().chatCall(who, read.body);
    return browserJson(r.body, r.status);
  } catch (error) {
    return browserFailed(error);
  }
}
