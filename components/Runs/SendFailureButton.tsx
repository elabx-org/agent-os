"use client";

import { toast } from "sonner";
import type { Session } from "@/lib/db";
import { HUB_TARGET } from "@/lib/machine-marker";
import { failureDraft } from "@/lib/runs/draft";
import type { RunPageData } from "@/lib/runs/page";
import { draftInput, failureChoice } from "@/lib/runs/screen";
import { setSessionView } from "@/lib/session-views";
import { putRunDraft, whenRunDraftLands } from "@/stores/runDraft";

export type SendFailure =
  | { kind: "send"; send: () => void }
  | { kind: "gone" }
  | null;

/**
 * "Send the failure to the chat": only for a failed run started by a chat
 * on this server that is still here. It puts a labelled, fenced note in
 * that chat's message box as a draft and opens the chat; the person reads
 * it and presses send. Nothing is sent or typed anywhere from here
 */
export function sendFailure({
  data,
  sessions,
  tab,
  openChat,
}: {
  data: RunPageData;
  sessions: Session[];
  /** The tab's machine: null or the hub is this server */
  tab: string | null;
  openChat: (session: Session) => void;
}): SendFailure {
  const choice = failureChoice({
    data,
    sessionIds: sessions.map((s) => s.id),
    onHub: !tab || tab === HUB_TARGET,
  });
  if (choice !== "send") return choice ? { kind: choice } : null;
  const session = sessions.find((s) => s.id === data.run.startedBy?.sessionId);
  const input = draftInput(data);
  if (!session || !input) return null;
  return {
    kind: "send",
    send: () => {
      const ts = putRunDraft(session.id, failureDraft(input));
      // The message box is in a Claude chat's chat view, not its terminal
      if ((session.agent_type || "claude") === "claude")
        setSessionView(session.id, "chat");
      openChat(session);
      // Said only once its chat's message box took it
      void whenRunDraftLands(ts).then((landed) => {
        if (landed)
          toast.success(
            "The failure is in the chat's message box. Read it, then press send."
          );
        else
          toast.error(
            "The chat's message box didn't open, so nothing was put in it. Open the chat in its chat view, then try again."
          );
      });
    },
  };
}
