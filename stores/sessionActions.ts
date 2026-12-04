import { proxy } from "valtio";

/**
 * What the focused session's ⋯ offers beyond the column, for the column's
 * More and the iOS app's (the pane header's ⋯ is hidden on the closed Duo
 * and beside the pills). The focused pane's title bar keeps it current and
 * registers the handlers behind it.
 */
export const sessionActionsStore = proxy<{
  /** The session in view, for Copy session ID */
  sessionId: string | null;
  /** Its agent or models can be changed (N-Switch) */
  model: boolean;
  /** Its project has scripts to run (not Uncategorized) */
  scripts: boolean;
  /** It can be settled (N-Settle) */
  settle: boolean;
  /** A goal can be set on it (Labs' Automations and goals) */
  goal: boolean;
  /**
   * The owner's marks on it (the new look, components/Attention): what
   * More offers to read, snooze, pin, note, find and export; null while off
   */
  attention: {
    unread: boolean;
    snoozed: boolean;
    pinned: boolean;
    /** A Claude conversation: Find in chat and Export chat */
    chat: boolean;
  } | null;
}>({
  sessionId: null,
  model: false,
  scripts: false,
  settle: false,
  goal: false,
  attention: null,
});
