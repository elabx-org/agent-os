/**
 * Opening a place (lib/places.ts). With Labs' New look on the desktop shell
 * a place with a page opens it beside the sidebar (Now included); anywhere
 * else it goes the way the column's item does (runNav)
 */

import { layoutStore } from "@/hooks/useLayoutMode";
import { deskShell } from "@/lib/density-class";
import { isNative } from "@/lib/native-bridge";
import { runNav } from "@/lib/nav-actions";
import type { Place } from "@/lib/places";
import { placesStore } from "@/stores/places";
import { openPage, workspacePageStore } from "@/stores/workspacePage";
import { closeSettings } from "@/stores/settingsPage";

export function openPlace(place: Place): void {
  const shell = deskShell({
    newLook: placesStore.newLook,
    mode: layoutStore.mode,
    native: isNative(),
  });
  if (!shell || !place.page) return runNav(place.nav);
  // Runs stays behind its flag, as its nav route does
  if (place.needs === "runs" && !placesStore.runs) return;
  if (place.needs === "pullRequests" && !placesStore.pullRequests) return;
  if (place.needs === "todos" && !placesStore.todos) return;
  if (place.needs === "automations" && !placesStore.automations) return;
  if (place.needs === "library" && !placesStore.coordinator) return;
  closeSettings();
  // Already there (the list, not a run's detail): nothing to push
  const page = workspacePageStore.page;
  // One pull request open: its list is the place
  if (page?.kind === "pulls" && place.page === "pulls" && page.number)
    return openPage({ kind: "pulls" });
  // One to-do open: its list is the place
  if (page?.kind === "todos" && place.page === "todos" && page.todoId)
    return openPage({ kind: "todos" });
  // One automation open: its list is the place
  if (
    page?.kind === "automations" &&
    place.page === "automations" &&
    page.automationId
  )
    return openPage({ kind: "automations" });
  // The Library filtered to one plan: the whole Library is the place
  if (page?.kind === "library" && place.page === "library" && page.planId)
    return openPage({ kind: "library" });
  if (page?.kind === place.page && !("runId" in page && page.runId)) return;
  openPage({ kind: place.page } as Parameters<typeof openPage>[0]);
}
