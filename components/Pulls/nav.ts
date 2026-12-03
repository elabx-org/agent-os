import { backPage, openPage, workspacePageStore } from "@/stores/workspacePage";

/**
 * Moving between the list and one pull request on the same page. Side by
 * side (desktop, the open Duo) a row only changes what's beside the list;
 * on one page it goes on top, so Back returns to the list, then the page
 * before
 */
export function showPull(repo: string, number: number, beside: boolean) {
  const page = { kind: "pulls" as const, repo, number };
  if (beside && workspacePageStore.page?.kind === "pulls")
    workspacePageStore.page = page;
  else openPage(page);
}

/** Back to the list: the way it came when it came from there */
export function showList() {
  const previous = workspacePageStore.previous;
  if (previous?.kind === "pulls" && !previous.number) return backPage();
  workspacePageStore.page = { kind: "pulls" };
}
