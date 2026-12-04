import { backPage, openPage, workspacePageStore } from "@/stores/workspacePage";

/**
 * Between the list and one automation on the same page. Side by side
 * (desktop, the open Duo) a row only changes what's beside the list; on one
 * page it goes on top, so Back returns to the list, then the page before
 */
export function showAutomation(automationId: string, beside: boolean) {
  const page = { kind: "automations" as const, automationId };
  if (beside && workspacePageStore.page?.kind === "automations")
    workspacePageStore.page = page;
  else openPage(page);
}

/** Back to the list: the way it came when it came from there */
export function showAutomationList() {
  const previous = workspacePageStore.previous;
  if (previous?.kind === "automations" && !previous.automationId)
    return backPage();
  workspacePageStore.page = { kind: "automations" };
}
