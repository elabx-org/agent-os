"use client";

import { useEffect, useMemo, useRef } from "react";
import { useSnapshot } from "valtio";
import { toast } from "sonner";
import { ADialog } from "@/components/a/ADialog";
import { ActionSheet } from "@/components/ui/action-sheet";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ExportSheet } from "@/components/Chat/ExportSheet";
import { jumpTo, replyContextStore } from "@/components/ReplyContext/store";
import {
  attentionKey,
  useAttention,
  useAttentionActions,
  usePinActions,
} from "@/data/attention";
import { useProjectsQuery } from "@/data/projects/queries";
import { useSessionsQuery } from "@/data/sessions/queries";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { useMacApp } from "@/hooks/useMacHost";
import { displayTitle, useListTitles } from "@/hooks/useSessionTitles";
import { snoozeChoices } from "@/lib/attention/rules";
import { splitMarkKey } from "@/lib/attention/types";
import { registerAttentionNav, registerNavHandlers } from "@/lib/nav-actions";
import { toggleMacInspector } from "@/hooks/useMacHost";
import {
  attentionStore,
  closeAttentionSheet,
  openAttentionSheet,
  openFind,
} from "@/stores/attention";
import { dockStore, setDockOpen, setDockTab } from "@/stores/dock";
import { macHostStore } from "@/stores/macHost";
import { mobileNavStore } from "@/stores/mobileNav";
import { runningStore } from "@/stores/running";
import { sessionActionsStore } from "@/stores/sessionActions";
import { markUnreadOnScreen, sessionAttention } from "./menus";
import { NotesPanel } from "./NotesPanel";
import { deviceZone, useMachineSessions } from "./RowMarks";

/**
 * The owner's marks on the focused session (the new look): what the
 * session menus' Notes and pins, Find in chat, Export chat, Mark as read
 * or unread, Snooze and Pin do, the sheets they open, and what the touch
 * More offers. Draws nothing and registers nothing while the marks aren't
 * available.
 */
export function AttentionHost() {
  const attention = useAttention();
  if (!attention.available) return null;
  return <Host />;
}

function Host() {
  const attention = useAttention();
  const actions = useAttentionActions();
  const { sessionId } = useSnapshot(runningStore);
  const { statuses } = useSnapshot(mobileNavStore);
  const { sheet } = useSnapshot(attentionStore);
  const sessions = useSessionsQuery().data?.sessions;
  const session = sessions?.find((s) => s.id === sessionId) ?? null;
  const titles = useListTitles(
    useMemo(() => (session ? [session] : []), [session])
  );
  const title = session ? displayTitle(session, titles).title : "";
  const { data: projects } = useProjectsQuery();
  const project =
    projects?.find((p) => p.id === session?.project_id && !p.is_uncategorized)
      ?.name ?? null;
  const status = sessionId ? statuses[sessionId]?.status : null;
  const a = session
    ? sessionAttention(attention, session, { status, onScreen: false })
    : null;
  const chat = !!session && (session.agent_type || "claude") === "claude";
  const mode = useLayoutMode();
  const desktop = mode === "desktop";
  const mac = useMacApp();

  // What the touch More offers for this session (lib/column-spec.ts)
  const unread = a?.unread ?? false;
  const snoozed = a ? a.snooze !== "none" : false;
  const pinned = a?.pinned ?? false;
  useEffect(() => {
    sessionActionsStore.attention = session
      ? { unread, snoozed, pinned, chat }
      : null;
  }, [session, unread, snoozed, pinned, chat]);
  useEffect(
    () => () => {
      sessionActionsStore.attention = null;
    },
    []
  );

  // The session menus' items reach here (lib/nav-actions.ts)
  const latest = useRef({ a, session, desktop, mac, actions });
  latest.current = { a, session, desktop, mac, actions };
  useEffect(
    () =>
      registerAttentionNav((action) => {
        const { a, session, desktop, mac, actions } = latest.current;
        if (!a || !session) return;
        switch (action) {
          case "notes":
            // The dock's Notes tab where the dock has room, else a sheet
            if (desktop && dockStore.room) {
              setDockTab("notes");
              if (mac) {
                if (!macHostStore.inspector) toggleMacInspector();
              } else setDockOpen(true);
              return;
            }
            return openAttentionSheet("notes", a.key, session.id);
          case "findInChat":
            return openFind(a.key);
          case "exportChat":
            return openAttentionSheet("export", a.key, session.id);
          case "markRead":
            return actions.markRead(a.key);
          case "markUnread":
            return markUnreadOnScreen(actions, a.key, true);
          case "snooze":
            if (a.snooze !== "none") return actions.unsnooze(a.key);
            return openAttentionSheet("snooze", a.key, session.id);
          case "pin":
            return a.pinned ? actions.unpin(a.key) : actions.pin(a.key);
        }
      }),
    []
  );

  // A sheet's session went (deleted, or another one focused): it closes
  const sheetFor = sheet && session && sheet.sessionId === session.id;
  useEffect(() => {
    if (sheet && !sheetFor) closeAttentionSheet();
  }, [sheet, sheetFor]);

  // The column's × closes the sheet while it's up
  const sheetOpen = !!sheetFor;
  useEffect(() => {
    if (!sheetOpen) return;
    mobileNavStore.sheet = "attention";
    const unregister = registerNavHandlers({ closeSheet: closeAttentionSheet });
    return () => {
      unregister();
      if (mobileNavStore.sheet === "attention") mobileNavStore.sheet = null;
    };
  }, [sheetOpen]);

  useMachinePrune();
  useJumpMissed();

  if (!session || !a) return null;
  const onOpenChange = (open: boolean) => {
    if (!open) closeAttentionSheet();
  };
  return (
    <>
      <ActionSheet
        open={sheetFor === true && sheet?.kind === "snooze"}
        onOpenChange={onOpenChange}
        title={`Snooze ${title}`}
        // One line in the sheet: the part that matters most
        description="Permission requests still come through."
        groups={[
          snoozeChoices(Date.now(), deviceZone(), attention.times).map((c) => ({
            label: c.label,
            onSelect: () => actions.snooze(a.key, c.until),
          })),
        ]}
      />
      <NotesSheet
        open={sheetFor === true && sheet?.kind === "notes"}
        onOpenChange={onOpenChange}
        title={title}
        markKey={a.key}
        sessionId={session.id}
        desktop={desktop}
      />
      {chat && (
        <ExportSheet
          session={session}
          title={title}
          project={project}
          markKey={a.key}
          open={sheetFor === true && sheet?.kind === "export"}
          onOpenChange={onOpenChange}
        />
      )}
    </>
  );
}

function NotesSheet({
  open,
  onOpenChange,
  title,
  markKey,
  sessionId,
  desktop,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  markKey: string;
  sessionId: string;
  desktop: boolean;
}) {
  // Picking a pin closes the sheet, then the chat scrolls to it
  const onJump = (itemId: string) => {
    onOpenChange(false);
    jumpTo(sessionId, itemId, { deep: true, switchView: true });
  };
  if (desktop)
    return (
      <ADialog
        open={open}
        onOpenChange={onOpenChange}
        title="Notes and pins"
        description={title}
        maxWidth="sm:max-w-md"
        contentClassName="py-2 max-h-[70vh] flex flex-col min-h-0"
      >
        {open && <NotesPanel markKey={markKey} touch={false} onJump={onJump} />}
      </ADialog>
    );
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sheet-surface bg-[var(--sheet)]">
        <SheetHeader>
          <SheetTitle>Notes and pins</SheetTitle>
          <SheetDescription className="truncate">{title}</SheetDescription>
        </SheetHeader>
        {open && (
          <NotesPanel
            markKey={markKey}
            touch
            onJump={onJump}
            className="px-5 pb-3"
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

/**
 * Forgets a machine's marks for sessions it no longer lists: once per page
 * load per machine, after its full list came in (the server keeps rows
 * touched in the last 10 minutes)
 */
function useMachinePrune() {
  const rows = useMachineSessions();
  const { prune } = useAttentionActions();
  const done = useRef(new Set<string>());
  useEffect(() => {
    const byMachine = new Map<string, string[]>();
    for (const key of rows.keys()) {
      const { machine, id } = splitMarkKey(key);
      if (!machine) continue;
      byMachine.set(machine, [...(byMachine.get(machine) ?? []), id]);
    }
    for (const [machine, ids] of byMachine) {
      if (done.current.has(machine)) continue;
      done.current.add(machine);
      prune(machine, ids);
    }
  }, [rows, prune]);
}

/** A pinned message that isn't in the conversation any more */
function useJumpMissed() {
  const { jumpMissed } = useSnapshot(replyContextStore);
  const key = jumpMissed ? attentionKey(jumpMissed.sessionId) : null;
  const { unpinMessage } = usePinActions(key);
  const at = jumpMissed?.at;
  useEffect(() => {
    if (!jumpMissed || !at) return;
    const { itemId } = jumpMissed;
    toast("That message isn't in this conversation any more", {
      action: { label: "Unpin", onClick: () => unpinMessage(itemId) },
    });
    replyContextStore.jumpMissed = null;
    // Once per miss
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
}
