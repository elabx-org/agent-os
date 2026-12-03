"use client";

import { toast } from "sonner";
import type { Session } from "@/lib/db";
import { NOT_LANDED_TOAST } from "@/lib/pulls/words";
import { setSessionView } from "@/lib/session-views";
import { putRunDraft, whenRunDraftLands } from "@/stores/runDraft";

/**
 * "Send to the chat": puts a labelled, fenced note in the chat's message
 * box as a draft and opens the chat, as "Send the failure to the chat"
 * does for a run (components/Runs/SendFailureButton.tsx). The owner reads
 * it there and presses send; nothing is sent or typed from here
 */
export function sendToChat({
  session,
  text,
  landed,
  openChat,
}: {
  session: Session;
  text: string;
  /** Said once the chat's message box took it */
  landed: string;
  openChat: (session: Session) => void;
}): void {
  const ts = putRunDraft(session.id, text);
  // The message box is in a Claude chat's chat view, not its terminal
  if ((session.agent_type || "claude") === "claude")
    setSessionView(session.id, "chat");
  openChat(session);
  void whenRunDraftLands(ts).then((ok) => {
    if (ok) toast.success(landed);
    else toast.error(NOT_LANDED_TOAST);
  });
}
