import {
  browserBody,
  browserFailed,
  browserJson,
  chatGuard,
} from "@/lib/browser/guard";
import { machineEngine } from "@/lib/browser/engine";
import { browserHub, chatWho } from "@/lib/browser/server";
import { machineName } from "@/lib/browser/settings";
import { isMachineMode } from "@/lib/link/machine";

export const dynamic = "force-dynamic";

// POST /api/browser/chat {op, ...} - a chat on this server drives its own
// browser (the agent-os MCP tools browser_*). Only a chat here, by its own
// actor; never the owner's page, never a session on another machine. 404
// as if it weren't there with Labs' Browser for chats off; 403 chats_off
// until the owner turns on Let chats use a browser. On a linked machine:
// its own chats, in a browser on this machine, only while its hub's word
// is on (403 machine_off), with the browser found installed here
export async function POST(request: Request) {
  const guard = chatGuard(request);
  if ("refuse" in guard) return guard.refuse;
  const who = chatWho(guard.sessionId);
  if (!who) return browserJson({ error: "Which session?" }, 403);
  const read = await browserBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    if (isMachineMode()) {
      const engine = await machineEngine();
      if (engine.state !== "ready" && engine.state !== "fake")
        return browserJson(
          {
            error: `No Chrome, Edge or Chromium is installed on ${machineName()}, so its chats have no browser. Tell the user instead of retrying.`,
            code: "no_engine",
          },
          409
        );
    }
    const r = await browserHub().chatCall(who, read.body);
    return browserJson(r.body, r.status);
  } catch (error) {
    return browserFailed(error);
  }
}
