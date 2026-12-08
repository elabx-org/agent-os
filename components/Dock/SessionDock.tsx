"use client";

import {
  useRef,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useSnapshot } from "valtio";
import { PanelRightClose } from "lucide-react";
import type { Session } from "@/lib/db";
import {
  changedFiles,
  clampDockWidth,
  DOCK_WIDTH_MIN,
  DOCK_WIDTH_STEP,
  dockTabs,
  pickDockTab,
  type DockTabId,
} from "@/lib/dock";
import { useGitStatus } from "@/data/git/queries";
import {
  dockStore,
  setDockOpen,
  setDockTab,
  setDockWidth,
} from "@/stores/dock";
import { toggleMacInspector, useMacApp } from "@/hooks/useMacHost";
import { useAttention } from "@/data/attention";
import { useFlag } from "@/hooks/useFlags";
import {
  useIsCoordinator,
  useNeedsYou,
} from "@/components/Coordinator/CoordinatorTag";
import { useTabMachineId } from "@/data/machines";
import { HUB_TARGET } from "@/lib/machine-marker";
import { placesStore } from "@/stores/places";
import { DOCK_BODIES } from "./tabs";

/**
 * The right dock beside a session (New look, desktop and the Mac app): a
 * fixed-width column of tabs from lib/dock.ts, remembered per device. The
 * Mac window floats it as its inspector (data-mac-pane).
 */
export function SessionDock({ session }: { session: Session }) {
  const { tab: saved, width } = useSnapshot(dockStore);
  const asideRef = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; from: number } | null>(null);
  /** The width the session and the dock share, and the dock's own now */
  const measure = () => {
    const el = asideRef.current;
    return {
      row: el?.parentElement?.clientWidth ?? window.innerWidth,
      now: el?.getBoundingClientRect().width ?? DOCK_WIDTH_MIN,
    };
  };
  const onEdgeDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, from: measure().now };
  };
  const onEdgeMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    // The edge is the dock's left side: left is wider
    setDockWidth(
      clampDockWidth(d.from + d.x - e.clientX, measure().row),
      false
    );
  };
  const onEdgeUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
    setDockWidth(dockStore.width); // kept once, when the drag ends
  };
  const onEdgeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const { row, now } = measure();
    let next: number | null;
    if (e.key === "ArrowLeft") next = now + DOCK_WIDTH_STEP;
    else if (e.key === "ArrowRight") next = now - DOCK_WIDTH_STEP;
    else if (e.key === "Home") next = DOCK_WIDTH_MIN;
    else if (e.key === "End") next = row;
    else if (e.key === "Enter") next = null;
    else return;
    e.preventDefault();
    setDockWidth(next === null ? null : clampDockWidth(next, row));
  };
  const mac = useMacApp();
  const folder = session.working_directory ?? "";
  // Notes only while the owner's marks are there (the new look, 1E)
  const { available } = useAttention();
  // Simulator while Labs' iOS Simulator is on (with no Mac, it says why)
  const simOn = useFlag("simulator");
  // Browser while Labs' Browser for chats is on (a chat on a linked
  // machine uses that machine's own while the owner turned it on there in
  // Settings, Browser; otherwise the panel says so)
  const browserOn = useFlag("chatBrowser");
  // Run while Labs' Runs is on, for a chat on this server (the one place
  // its runs start), as the chat's run cards
  const { runs: runsFlag } = useSnapshot(placesStore);
  const tabMachine = useTabMachineId();
  const runsOn = runsFlag && (!tabMachine || tabMachine === HUB_TARGET);
  // Work for a chat with a plan (Labs' Coordinator chats)
  const coordinator = useIsCoordinator(session.id);
  const needsYou = useNeedsYou(session.id);
  const tabs = dockTabs({
    folder: !!folder,
    attention: available,
    runs: runsOn,
    simulator: simOn,
    browser: browserOn,
    coordinator,
  });
  const tab = pickDockTab(saved, tabs);
  const { data } = useGitStatus(folder);
  const changes = changedFiles(data).length;
  const tabRefs = useRef(new Map<DockTabId, HTMLButtonElement>());
  const Body = DOCK_BODIES[tab];

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const at = tabs.findIndex((t) => t.id === tab);
    const step = e.key === "ArrowRight" ? 1 : -1;
    const next = tabs[(at + step + tabs.length) % tabs.length];
    setDockTab(next.id);
    tabRefs.current.get(next.id)?.focus();
  };

  // Four tabs (with Labs' Simulator) still fit the bar beside its button;
  // five or more closer still, and past that the strip scrolls
  const crowded = tabs.length >= 4;
  const tabPad = tabs.length >= 5 ? "0 5px" : "0 7px";

  return (
    <aside
      ref={asideRef}
      aria-label="Side panel"
      data-nx="dock"
      data-mac-pane="inspector"
      // A dragged width never leaves the session beside it without room
      style={
        width === null
          ? undefined
          : { width: `min(${width}px, max(${DOCK_WIDTH_MIN}px, 100% - 380px))` }
      }
      className="bg-sidebar-background border-border relative flex min-h-0 shrink-0 flex-col border-l"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Side panel width"
        aria-valuenow={width ?? undefined}
        aria-valuemin={DOCK_WIDTH_MIN}
        title="Drag to resize. Double-click for the usual width."
        tabIndex={0}
        data-nx="dock-edge"
        onPointerDown={onEdgeDown}
        onPointerMove={onEdgeMove}
        onPointerUp={onEdgeUp}
        onPointerCancel={onEdgeUp}
        onDoubleClick={() => setDockWidth(null)}
        onKeyDown={onEdgeKey}
      />
      <div data-nx="dock-bar" style={crowded ? { paddingLeft: 6 } : undefined}>
        <div
          role="tablist"
          aria-label="Side panel"
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          onKeyDown={onKeyDown}
        >
          {tabs.map((t) => {
            const selected = t.id === tab;
            const count =
              t.id === "changes" && changes > 0
                ? changes
                : t.id === "work" && needsYou > 0
                  ? needsYou
                  : null;
            return (
              <button
                key={t.id}
                ref={(el) => {
                  if (el) tabRefs.current.set(t.id, el);
                  else tabRefs.current.delete(t.id);
                }}
                type="button"
                role="tab"
                id={`dock-tab-${t.id}`}
                aria-selected={selected}
                aria-controls="dock-panel"
                aria-label={
                  count === null
                    ? undefined
                    : t.id === "work"
                      ? `${t.label}, ${count} ${count === 1 ? "needs" : "need"} you`
                      : `${t.label}, ${count} ${count === 1 ? "file" : "files"}`
                }
                tabIndex={selected ? 0 : -1}
                data-nx="dock-tab"
                style={crowded ? { padding: tabPad, gap: 4 } : undefined}
                onClick={(e) => {
                  setDockTab(t.id);
                  e.currentTarget.scrollIntoView({
                    block: "nearest",
                    inline: "nearest",
                  });
                }}
              >
                {t.label}
                {count !== null && <span data-nx="count">{count}</span>}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          data-nx="dock-hide"
          aria-label="Hide side panel"
          title="Hide side panel"
          onClick={() => {
            if (mac) toggleMacInspector();
            else setDockOpen(false);
            // The button goes with the dock: the keyboard lands on the
            // header's Show side panel, or the box being typed in
            requestAnimationFrame(() => focusAfterDock(document));
          }}
          className="text-muted-foreground hover:text-foreground hover:bg-secondary flex h-[var(--nx-btn-sm)] w-[var(--nx-btn-sm)] shrink-0 items-center justify-center rounded-md"
        >
          <PanelRightClose aria-hidden className="h-4 w-4" />
        </button>
      </div>
      <div
        role="tabpanel"
        id="dock-panel"
        aria-labelledby={`dock-tab-${tab}`}
        className="flex min-h-0 flex-1 flex-col"
      >
        <Body key={`${session.id}:${tab}`} session={session} />
      </div>
    </aside>
  );
}

/** Where the keyboard goes once the dock has gone: its toggle, else the
 *  composer or terminal on screen */
function focusAfterDock(root: ParentNode) {
  const shown = (el: HTMLElement | null) =>
    !!el && el.offsetParent !== null ? el : null;
  const pick = (sel: string) =>
    Array.from(root.querySelectorAll<HTMLElement>(sel)).find((el) => shown(el));
  const target =
    pick('[data-nx="dock-toggle"]') ??
    pick("textarea:not(.xterm-helper-textarea)") ??
    pick(".xterm-helper-textarea");
  target?.focus({ preventScroll: true });
}
