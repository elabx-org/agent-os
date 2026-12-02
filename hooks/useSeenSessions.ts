"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useSnapshot } from "valtio";
import { useAttention, attentionKey, type Attention } from "@/data/attention";
import { onScreenSessions } from "@/lib/attention/rules";
import { splitMarkKey } from "@/lib/attention/types";
import { layoutStore } from "@/hooks/useLayoutMode";
import { mobileNavStore } from "@/stores/mobileNav";
import { newSurfaceStore } from "@/stores/newSurface";
import { placesStore } from "@/stores/places";
import { settingsPageStore } from "@/stores/settingsPage";
import { surfaceStore } from "@/stores/surface";
import { workspacePageStore } from "@/stores/workspacePage";
import { attentionStore, type Boundary } from "@/stores/attention";
import type { SeenKey } from "@/hooks/usePresence";
import type { PaneLayout, PaneState } from "@/lib/panes";

const noop = () => () => {};
const visibilitySubscribe = (cb: () => void) => {
  document.addEventListener("visibilitychange", cb);
  return () => document.removeEventListener("visibilitychange", cb);
};
const visibleNow = () => document.visibilityState === "visible";

function boundaryOf(attention: Attention, key: string): Boundary {
  const mark = attention.mark(key);
  return {
    seenAt: mark?.seenAt ?? null,
    unread: attention.unread(key),
    eventKind: mark?.eventKind ?? null,
    asking: mark?.asking ?? false,
  };
}

/**
 * The sessions whose Chat or Terminal is on screen right now, keyed as the
 * owner's marks are, for usePresence's `seen` (the new look only). As a
 * session comes on screen, what the owner had seen of it is kept
 * (stores/attention.ts openedWith) for the chat's "New since you were last
 * here" and its recap, before the server stamps it seen; it goes when the
 * session leaves the screen. Undefined while the new look is off or the
 * marks aren't there: then presence is sent exactly as before, and this
 * adds no listener.
 */
export function useSeenSessions(
  focusedSessionId: string | null | undefined,
  otherSessionIds: readonly (string | null | undefined)[]
): SeenKey[] | undefined {
  const attention = useAttention();
  const { newLook } = useSnapshot(placesStore);
  const on = newLook && attention.available;
  const visible = useSyncExternalStore(
    on ? visibilitySubscribe : noop,
    on ? visibleNow : () => true,
    () => true
  );
  const settings = useSnapshot(settingsPageStore).open;
  const page = useSnapshot(workspacePageStore).page;
  const { viewMode, inboxOpen } = useSnapshot(mobileNavStore);
  const newOpen = useSnapshot(newSurfaceStore).open;
  const home = useSnapshot(surfaceStore).home;
  const mode = useSnapshot(layoutStore).mode;
  const { suppressSeen } = useSnapshot(attentionStore);

  const othersKey = otherSessionIds.filter(Boolean).join(",");
  const keys = useMemo(() => {
    if (!on) return [];
    // Home covers the session only where one view shows at a time
    const homeCovers = home && (mode === "phone" || mode === "duo-closed");
    const desktop = mode === "desktop";
    return onScreenSessions({
      visible,
      covered: settings || !!page || inboxOpen || newOpen || homeCovers,
      viewMode,
      focused: focusedSessionId ? attentionKey(focusedSessionId) : null,
      others: desktop
        ? othersKey
            .split(",")
            .filter(Boolean)
            .map((id) => attentionKey(id))
        : [],
    });
  }, [
    on,
    visible,
    settings,
    page,
    inboxOpen,
    newOpen,
    home,
    mode,
    viewMode,
    focusedSessionId,
    othersKey,
  ]);

  // Keep what was seen as each comes on screen; forget it as it leaves
  const keysText = keys.join(",");
  useEffect(() => {
    if (!on) return;
    const now = new Set(keysText ? keysText.split(",") : []);
    for (const key of now) {
      if (!attentionStore.openedWith[key])
        attentionStore.openedWith[key] = boundaryOf(attention, key);
    }
    for (const key of Object.keys(attentionStore.openedWith)) {
      if (!now.has(key)) delete attentionStore.openedWith[key];
    }
    // Marked unread while on screen: counts as seen again once it has left
    const kept = attentionStore.suppressSeen.filter((k) => now.has(k));
    if (kept.length !== attentionStore.suppressSeen.length)
      attentionStore.suppressSeen = kept;
    // `attention` is read as a session joins, not followed after
  }, [on, keysText]); // eslint-disable-line react-hooks/exhaustive-deps

  return useMemo(() => {
    if (!on) return undefined;
    return keys
      .filter((k) => !suppressSeen.includes(k))
      .map((k) => splitMarkKey(k));
  }, [on, keys, suppressSeen]);
}

/** The sessions the other drawn panes show (their active tabs) */
export function otherPaneSessions(
  state: PaneState,
  focusedPaneId: string
): (string | null)[] {
  const out: (string | null)[] = [];
  const walk = (layout: PaneLayout) => {
    if (layout.type === "leaf") {
      if (layout.paneId === focusedPaneId) return;
      const pane = state.panes[layout.paneId];
      const tab = pane?.tabs.find((t) => t.id === pane.activeTabId);
      out.push(tab?.sessionId ?? null);
    } else layout.children.forEach(walk);
  };
  walk(state.layout);
  return out;
}
