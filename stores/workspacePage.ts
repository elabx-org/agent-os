import { proxy } from "valtio";
import { subscribeKey } from "valtio/utils";
import { closeSettings, settingsPageStore } from "@/stores/settingsPage";

/** A page in the main area: what a phone sheet used to show */
export type WorkspacePage =
  // pipeline: opens on its Pipelines tab with that file's sheet (Find)
  | { kind: "project"; projectId: string; pipeline?: string }
  | { kind: "new"; projectId?: string; runAs?: "session" | "agent" }
  | { kind: "agent"; agentId: string }
  | { kind: "projectSettings"; projectId: string }
  | { kind: "inbox" }
  | { kind: "running"; sessionId?: string; port?: number }
  | { kind: "mocks"; sessionId?: string; projectId?: string }
  | { kind: "runners"; sessionId?: string }
  | { kind: "all" }
  // Labs' New look: Now as a page beside the desktop's sidebar
  | { kind: "now" }
  // Labs' Runs: the list, or one run's detail
  | { kind: "runs"; runId?: string }
  // Labs' iOS Simulator: a Mac's simulator, live (the phone, the closed
  // Duo, the desktop without the dock)
  | { kind: "simulator"; target?: string; udid?: string }
  // Labs' Pull requests: the list, or one pull request (repo and number)
  | { kind: "pulls"; repo?: string; number?: number }
  // Labs' New look on the desktop: every project, as a page
  | { kind: "projects" }
  // Labs' To-dos: the list or the board, or one to-do
  | { kind: "todos"; todoId?: string }
  // Labs' Automations and goals: the list, or one automation
  | { kind: "automations"; automationId?: string }
  // Labs' Browser for chats: one chat's browser (the phone, the closed Duo,
  // the desktop without the dock)
  | { kind: "browser"; sessionId: string }
  // Labs' Coordinator chats: one coordinator's Work (the phone, the closed
  // Duo, the desktop without the dock)
  // planId: that plan's board (else the chat's running or newest plan)
  | { kind: "work"; sessionId: string; planId?: string }
  // Labs' Coordinator chats: the Library, everything the plans' workers
  // delivered (planId: filtered to that plan)
  | { kind: "library"; planId?: string }
  // Labs' Runs: one chat's runs, the dock's Run tab as a page (the phone,
  // the Duo, the desktop without the dock)
  | { kind: "chatRuns"; sessionId: string };

export type WorkspacePageKind = WorkspacePage["kind"];

/**
 * The page standing in for the panes (the right page on the open Duo, the
 * main column on the web, the whole screen on a phone). The panes stay
 * mounted under it. One level of history: a project's settings go back to
 * the project.
 */
export const workspacePageStore = proxy<{
  page: WorkspacePage | null;
  previous: WorkspacePage | null;
}>({ page: null, previous: null });

export function openPage(page: WorkspacePage) {
  // Settings is its own layer; only one of them shows
  closeSettings();
  workspacePageStore.previous = workspacePageStore.page;
  workspacePageStore.page = page;
}

/** The page before, or none */
export function backPage() {
  workspacePageStore.page = workspacePageStore.previous;
  workspacePageStore.previous = null;
}

/** Whether a page was open */
export function closePage(): boolean {
  const wasOpen = !!workspacePageStore.page;
  workspacePageStore.page = null;
  workspacePageStore.previous = null;
  return wasOpen;
}

// The other way round: Settings opening closes the page
subscribeKey(settingsPageStore, "open", (open) => {
  if (open) closePage();
});
