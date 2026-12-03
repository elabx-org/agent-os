"use client";

import { useRef, type KeyboardEvent } from "react";
import { useSnapshot } from "valtio";
import { PanelRightClose } from "lucide-react";
import type { Session } from "@/lib/db";
import {
  changedFiles,
  dockTabs,
  pickDockTab,
  type DockTabId,
} from "@/lib/dock";
import { useGitStatus } from "@/data/git/queries";
import { dockStore, setDockOpen, setDockTab } from "@/stores/dock";
import { toggleMacInspector, useMacApp } from "@/hooks/useMacHost";
import { useAttention } from "@/data/attention";
import { useFlag } from "@/hooks/useFlags";
import { DOCK_BODIES } from "./tabs";

/**
 * The right dock beside a session (New look, desktop and the Mac app): a
 * fixed-width column of tabs from lib/dock.ts, remembered per device. The
 * Mac window floats it as its inspector (data-mac-pane).
 */
export function SessionDock({ session }: { session: Session }) {
  const { tab: saved } = useSnapshot(dockStore);
  const mac = useMacApp();
  const folder = session.working_directory ?? "";
  // Notes only while the owner's marks are there (the new look, 1E)
  const { available } = useAttention();
  // Simulator while Labs' iOS Simulator is on (with no Mac, it says why)
  const simOn = useFlag("simulator");
  const tabs = dockTabs({
    folder: !!folder,
    attention: available,
    simulator: simOn,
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

  // Four tabs (with Labs' Simulator) still fit the bar beside its button
  const crowded = tabs.length >= 4;

  return (
    <aside
      aria-label="Side panel"
      data-nx="dock"
      data-mac-pane="inspector"
      className="bg-sidebar-background border-border flex min-h-0 shrink-0 flex-col border-l"
    >
      <div data-nx="dock-bar" style={crowded ? { paddingLeft: 6 } : undefined}>
        <div
          role="tablist"
          aria-label="Side panel"
          className="flex min-w-0 items-center gap-0.5"
          onKeyDown={onKeyDown}
        >
          {tabs.map((t) => {
            const selected = t.id === tab;
            const count = t.id === "changes" && changes > 0 ? changes : null;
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
                  count !== null
                    ? `${t.label}, ${count} ${count === 1 ? "file" : "files"}`
                    : undefined
                }
                tabIndex={selected ? 0 : -1}
                data-nx="dock-tab"
                style={crowded ? { padding: "0 7px", gap: 4 } : undefined}
                onClick={() => setDockTab(t.id)}
              >
                {t.label}
                {count !== null && <span data-nx="count">{count}</span>}
              </button>
            );
          })}
        </div>
        <span className="flex-1" />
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
