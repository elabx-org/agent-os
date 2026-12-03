import { isAgentOrigin } from "@/lib/agent-origin";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import { simChatsNow } from "@/lib/sim/chat-hub";
import { hubSimOn } from "@/lib/sim/hub-word";

/**
 * The sign's marker on the session list the page already asks for every
 * 10 s: { simChats: n } while n chats use a simulator, and nothing at all
 * otherwise. So the page sends no request of its own for the sign until a
 * chat really uses one, and a page left open learns of it within 10 s.
 * Memory only while no chat uses one; never for a chat or another machine
 * (the uses themselves stay behind the owner's own /api/sim/chats)
 */
export function simChatsMarker(request: Request): { simChats?: number } {
  const n = simChatsNow(Date.now());
  if (n === 0) return {};
  if (isMachineMode() || !hubSimOn()) return {};
  if (isAgentOrigin(request) || fromMachine(request)) return {};
  return { simChats: n };
}
