"use client";

import { useState, type ReactNode } from "react";
import {
  Copy,
  FolderInput,
  GitBranchPlus,
  Laptop,
  Pencil,
  Pin,
  PinOff,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { Session } from "@/lib/db";
import type { ProjectWithDevServers } from "@/lib/projects";
import { HoldMenu } from "@/components/a/HoldMenu";
import { ActionSheet, type SheetAction } from "@/components/ui/action-sheet";
import type { useSessionListMutations } from "@/components/SessionList/hooks/useSessionListMutations";
import { useCanOfferMove } from "@/hooks/useWorktreeMove";
import { openMoveSheet } from "@/stores/moveSheet";
import { openContinueSheet } from "@/stores/continueSheet";
import { useCanContinueElsewhere } from "@/components/Session/ContinueOnSheet";
import { useAttention, useAttentionActions } from "@/data/attention";
import {
  attentionSheetActions,
  sessionAttention,
} from "@/components/Attention/menus";

type Mutations = ReturnType<typeof useSessionListMutations>;

/**
 * A Project page session row's actions (what its old SessionCard had):
 * hold it on touch, right-click it with a mouse. The row stays the mock's
 * plain .row, so they live on a sheet rather than a ⋯
 */
export function SessionRowActions({
  session,
  title,
  status,
  projects,
  actions,
  children,
}: {
  session: Session;
  title: string;
  /** Its status now, for a snooze a permission request passed over */
  status?: string | null;
  projects: ProjectWithDevServers[];
  actions: Mutations;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // N-Worktree: the page's MoveToWorktreeSheetPageHost draws it
  const movable = useCanOfferMove(session);
  const portable = useCanContinueElsewhere(session);

  const pinned = session.pinned_order != null;
  // The owner's marks (the new look): read or unread, snooze, pin
  const attention = useAttention();
  const attentionActions = useAttentionActions();
  const marks = attentionSheetActions(
    sessionAttention(attention, session, { status }),
    attentionActions,
    attention.times
  );
  const claude = session.agent_type === "claude";
  const others = projects.filter((p) => !p.is_uncategorized);
  const groups: SheetAction[][] = [
    [
      {
        label: "Rename",
        icon: Pencil,
        prompt: {
          title: "Rename session",
          value: session.name,
          onSubmit: (name: string) =>
            actions.handleRenameSession(session.id, name),
        },
      },
      // The new look's Pin (below) is this same pin
      ...(marks.length
        ? []
        : [
            {
              label: pinned ? "Unpin" : "Pin to top",
              icon: pinned ? PinOff : Pin,
              onSelect: () =>
                actions.handleTogglePinSession(session.id, !pinned),
            },
          ]),
    ],
    marks,
    claude
      ? [
          {
            label: "Fork session",
            icon: Copy,
            onSelect: () => actions.handleForkSession(session.id),
          },
          {
            label:
              actions.summarizingSessionId === session.id
                ? "Summarizing..."
                : "Fresh start",
            icon: Sparkles,
            disabled: actions.summarizingSessionId === session.id,
            onSelect: () => actions.handleSummarize(session.id),
          },
        ]
      : [],
    movable
      ? [
          {
            label: "Move to a worktree",
            icon: GitBranchPlus,
            onSelect: () => openMoveSheet(session.id),
          },
        ]
      : [],
    portable
      ? [
          {
            label: "Work on another machine",
            icon: Laptop,
            onSelect: () => openContinueSheet(session.id, title),
          },
        ]
      : [],
    others.length > 1
      ? [
          {
            label: "Move to project",
            icon: FolderInput,
            submenu: {
              title: "Move to project",
              groups: [
                others.map((p) => ({
                  label: p.name,
                  checked: p.id === session.project_id,
                  onSelect: () => {
                    if (p.id !== session.project_id)
                      actions.handleMoveSessionToProject(session.id, p.id);
                  },
                })),
              ],
            },
          },
        ]
      : [],
    [
      {
        label: "Delete session",
        icon: Trash2,
        destructive: true,
        onSelect: () => actions.handleDeleteSession(session.id),
      },
    ],
  ];

  return (
    <>
      <HoldMenu onOpen={() => setOpen(true)}>{children}</HoldMenu>
      <ActionSheet
        open={open}
        onOpenChange={setOpen}
        title={title}
        groups={groups.filter((g) => g.length > 0)}
      />
    </>
  );
}
