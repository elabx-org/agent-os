import { backPage, openPage, workspacePageStore } from "@/stores/workspacePage";

/**
 * Between the list and one to-do on the same page. Side by side (desktop,
 * the open Duo) a card only changes what's beside the list; on one page it
 * goes on top, so Back returns to the list, then the page before
 */
export function showTodo(todoId: string, beside: boolean) {
  const page = { kind: "todos" as const, todoId };
  if (beside && workspacePageStore.page?.kind === "todos")
    workspacePageStore.page = page;
  else openPage(page);
}

/** Back to the list: the way it came when it came from there */
export function showTodoList() {
  const previous = workspacePageStore.previous;
  if (previous?.kind === "todos" && !previous.todoId) return backPage();
  workspacePageStore.page = { kind: "todos" };
}
