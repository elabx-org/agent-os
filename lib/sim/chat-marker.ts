import { isAgentOrigin } from "@/lib/agent-origin";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import { simChatsNow } from "@/lib/sim/chat-hub";
import { pendingAsks } from "@/lib/sim/chat-grants";
import { hubSimOn } from "@/lib/sim/hub-word";

/**
 * The sign's marker on the session list the page already asks for every
 * 10 s: { simChats: n } while n chats use a simulator or wait for the
 * owner to say which one they may, and nothing at all
 * otherwise. So the page sends no request of its own for the sign until a
 * chat really uses one, and a page left open learns of it within 10 s.
 * Memory only while no chat uses one; never for a chat or another machine
 * (the uses themselves stay behind the owner's own /api/sim/chats)
 */
export function simChatsMarker(request: Request): { simChats?: number } {
  // A chat waiting for the owner's answer counts too: the sign shows it
  const now = Date.now();
  const n = simChatsNow(now) + pendingAsks(now).length;
  if (n === 0) return {};
  if (isMachineMode() || !hubSimOn()) return {};
  if (isAgentOrigin(request) || fromMachine(request)) return {};
  return { simChats: n };
}
