"use client";

import { tabMachine } from "@/lib/client/machine";
import {
  BellOff,
  Bell,
  FileDown,
  Mail,
  MailOpen,
  Moon,
  NotebookPen,
  Pin,
  PinOff,
  TextSearch,
} from "lucide-react";
import { toast } from "sonner";
import type { Session } from "@/lib/db";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import type { SheetAction } from "@/components/ui/action-sheet";
import {
  attentionKey,
  useAttention,
  useAttentionActions,
  type Attention,
  type AttentionActions,
} from "@/data/attention";
import { snoozeChoices, type SnoozeState } from "@/lib/attention/rules";
import { runNav } from "@/lib/nav-actions";
import { deviceZone } from "./RowMarks";

/** What the owner's menu items need to know about one session */
export interface SessionAttention {
  available: boolean;
  key: string;
  unread: boolean;
  snooze: SnoozeState;
  pinned: boolean;
}

/** A session's marks, for its menus; `onScreen` holds back the unread look */
export function sessionAttention(
  attention: Attention,
  session: Pick<Session, "id" | "pinned_order">,
  opts: { target?: string | null; status?: string | null; onScreen?: boolean }
): SessionAttention {
  const key = attentionKey(session.id, opts.target);
  // This server's own session keeps its pin on the session; any other
  // machine's (or the tab's machine's) is the owner's mark
  const local = !opts.target && !tabMachine();
  return {
    available: attention.available,
    key,
    unread: attention.unread(key, opts.onScreen),
    snooze: attention.snooze(key, opts.status),
    pinned: local ? session.pinned_order != null : attention.pinned(key),
  };
}

/** "Marked as unread…" while it is still on screen */
export function markUnreadOnScreen(
  actions: AttentionActions,
  key: string,
  onScreen: boolean
) {
  actions.markUnread(key);
  if (onScreen) toast("Marked as unread. It shows once you leave it.");
}

/**
 * The owner's items in a session's ⋯ (the desktop bar, the page header):
 * read or unread, snooze, pin, notes, find and export. Nothing unless the
 * marks are available
 */
export function AttentionMenuItems({
  session,
  status,
  chat,
}: {
  session: Session;
  status?: string | null;
  /** Its conversation can be shown (Claude): Find in chat and Export chat */
  chat: boolean;
}) {
  const attention = useAttention();
  const actions = useAttentionActions();
  if (!attention.available) return null;
  // The bar's ⋯ belongs to the session on screen
  const a = sessionAttention(attention, session, { status, onScreen: false });
  const choices = snoozeChoices(Date.now(), deviceZone(), attention.times);
  return (
    <>
      <DropdownMenuSeparator />
      {a.unread ? (
        <DropdownMenuItem onSelect={() => actions.markRead(a.key)}>
          <MailOpen className="h-4 w-4" />
          Mark as read
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem
          onSelect={() => markUnreadOnScreen(actions, a.key, true)}
        >
          <Mail className="h-4 w-4" />
          Mark as unread
        </DropdownMenuItem>
      )}
      {a.snooze !== "none" ? (
        <DropdownMenuItem onSelect={() => actions.unsnooze(a.key)}>
          <Bell className="h-4 w-4" />
          End snooze
        </DropdownMenuItem>
      ) : (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <BellOff className="h-4 w-4" />
            Snooze
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="min-w-[230px]">
            {choices.map((c) => (
              <DropdownMenuItem
                key={c.id}
                onSelect={() => actions.snooze(a.key, c.until)}
              >
                <Moon className="h-4 w-4" />
                {c.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      <DropdownMenuItem
        onSelect={() => (a.pinned ? actions.unpin(a.key) : actions.pin(a.key))}
      >
        {a.pinned ? (
          <PinOff className="h-4 w-4" />
        ) : (
          <Pin className="h-4 w-4" />
        )}
        {a.pinned ? "Unpin" : "Pin"}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => runNav("notes")}>
        <NotebookPen className="h-4 w-4" />
        Notes and pins
      </DropdownMenuItem>
      {chat && (
        <DropdownMenuItem onSelect={() => runNav("findInChat")}>
          <TextSearch className="h-4 w-4" />
          Find in chat
        </DropdownMenuItem>
      )}
      {chat && (
        <DropdownMenuItem onSelect={() => runNav("exportChat")}>
          <FileDown className="h-4 w-4" />
          Export chat
        </DropdownMenuItem>
      )}
    </>
  );
}

/**
 * The same for a row's hold or right-click sheet (a project page): read or
 * unread, snooze, pin. `group` is one more group of the sheet; empty while
 * the marks aren't there
 */
export function attentionSheetActions(
  a: SessionAttention,
  actions: AttentionActions,
  times: Attention["times"]
): SheetAction[] {
  if (!a.available) return [];
  const out: SheetAction[] = [
    a.unread
      ? {
          label: "Mark as read",
          icon: MailOpen,
          onSelect: () => actions.markRead(a.key),
        }
      : {
          label: "Mark as unread",
          icon: Mail,
          onSelect: () => actions.markUnread(a.key),
        },
  ];
  if (a.snooze !== "none")
    out.push({
      label: "End snooze",
      icon: Bell,
      onSelect: () => actions.unsnooze(a.key),
    });
  else
    out.push({
      label: "Snooze",
      icon: BellOff,
      submenu: {
        title: "Snooze",
        groups: [
          snoozeChoices(Date.now(), deviceZone(), times).map((c) => ({
            label: c.label,
            icon: Moon,
            onSelect: () => actions.snooze(a.key, c.until),
          })),
        ],
      },
    });
  out.push({
    label: a.pinned ? "Unpin" : "Pin",
    icon: a.pinned ? PinOff : Pin,
    onSelect: () => (a.pinned ? actions.unpin(a.key) : actions.pin(a.key)),
  });
  return out;
}
