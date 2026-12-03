"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight, MessageSquare } from "lucide-react";
import type { Session } from "@/lib/db";
import type { PullItem } from "@/lib/pulls/types";
import { cn } from "@/lib/utils";
import { sendChoice, type MachineChat } from "./filters";
import { PlainLine } from "./PullList";
import { sendToChat } from "./SendToChat";

/** What "Send to the chat" needs to know where it can go */
export interface SendCtx {
  pull: PullItem;
  machineChat: MachineChat | null;
  tabOnHub: boolean;
  hubName: string;
  /** This server's chats, while the tab is on it */
  sessions: Session[];
  openChat: (session: Session) => void;
}

/** Where "Send to the chat" can go from here, or the line saying why not */
export function choiceFor(send: SendCtx, what: "comments" | "failure") {
  return sendChoice({
    pull: send.pull,
    machineChat: send.machineChat,
    tabOnHub: send.tabOnHub,
    hubName: send.hubName,
    sessionIds: send.sessions.map((s) => s.id),
    what,
  });
}

/**
 * "Send … to the chat", or the one line that says why it can't. It puts
 * the note in the chat's message box and opens the chat; the owner presses
 * send there
 */
export function SendBar({
  send,
  what,
  label,
  landed,
  text,
  disabled,
  className,
}: {
  send: SendCtx;
  what: "comments" | "failure";
  label: string;
  /** The toast once the message box took it */
  landed: string;
  text: string;
  disabled: boolean;
  className?: string;
}) {
  const choice = choiceFor(send, what);
  if (choice.kind === "blocked")
    return (
      <PlainLine className={cn("px-1", className)}>
        <span data-pull-send-blocked>{choice.line}</span>
      </PlainLine>
    );
  const session = send.sessions.find((s) => s.id === choice.sessionId)!;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5",
        className
      )}
    >
      <button
        type="button"
        disabled={disabled}
        data-pull-send={what}
        onClick={() =>
          sendToChat({ session, text, landed, openChat: send.openChat })
        }
        className="pill pill-primary nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] inline-flex h-[44px] flex-none items-center gap-1.5 px-4 text-[15px] whitespace-nowrap disabled:opacity-50"
      >
        <MessageSquare aria-hidden className="h-4 w-4 flex-none" />
        {label}
      </button>
      <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] min-w-0 text-[13px] [overflow-wrap:anywhere]">
        {`Goes to ${choice.chatName} as a draft. You press send there.`}
      </span>
    </div>
  );
}

/** "See what goes": the note exactly as it will sit in the message box */
export function DraftPreview({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="text-muted-foreground hover:text-foreground nx-desk:min-h-0 nx-desk:text-[length:var(--nx-fs-sm)] inline-flex min-h-[38px] items-center gap-1 self-start px-1 text-[13px] font-medium"
      >
        {open ? (
          <ChevronDown aria-hidden className="h-3.5 w-3.5" />
        ) : (
          <ChevronRight aria-hidden className="h-3.5 w-3.5" />
        )}
        See what goes to the chat
      </button>
      {open && (
        <p
          data-pull-draft
          className="bg-nx-b1 border-border nx-desk:text-[length:var(--nx-fs-sm)] max-h-[300px] overflow-y-auto rounded-[10px] border px-3 py-2.5 text-[13px] leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap"
        >
          {text}
        </p>
      )}
    </div>
  );
}
