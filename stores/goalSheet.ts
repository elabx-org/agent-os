import { proxy } from "valtio";

/**
 * Labs' Automations and goals: the chat whose Set a goal sheet is open,
 * from its ⋯ menu or the column's More (the pane's strip hosts the sheet)
 */
export const goalSheetStore = proxy<{ sessionId: string | null }>({
  sessionId: null,
});

export function openGoalSheet(sessionId: string): void {
  goalSheetStore.sessionId = sessionId;
}

export function closeGoalSheet(): void {
  goalSheetStore.sessionId = null;
}
