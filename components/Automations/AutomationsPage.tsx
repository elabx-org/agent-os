"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CalendarClock, ChevronLeft, Plus } from "lucide-react";
import { openOnMachine } from "@/components/Machines/useOtherMachinesNow";
import { pagePad, useRunsLayout } from "@/components/Runs/layout";
import { useTodoWorld } from "@/components/Todos/useTodoWorld";
import { confirmAction } from "@/components/ui/confirm";
import {
  useSpreadFold,
  useSpreadPages,
} from "@/components/views/SessionSpread";
import type { PageProps } from "@/components/WorkspacePage/pages";
import { useAutomations, useHubWrite } from "@/data/automations";
import { useTabMachineId } from "@/data/machines";
import { useViewport } from "@/hooks/useViewport";
import {
  automationsSubline,
  groupOf,
  nextText,
  scheduleShort,
  whenText,
  type AutoGroup,
} from "@/lib/automations/rules";
import {
  HERE,
  type Automation,
  type AutomationRun,
} from "@/lib/automations/types";
import { HUB_TARGET } from "@/lib/machine-marker";
import { runNav } from "@/lib/nav-actions";
import { cn } from "@/lib/utils";
import { setMacPageDetail } from "@/stores/macHost";
import { AutomationDetail, type AutomationActions } from "./AutomationDetail";
import { AutomationForm } from "./AutomationForm";
import { ComingUpList } from "./ComingUp";
import { showAutomation, showAutomationList } from "./nav";

const GROUP_LABEL: Record<AutoGroup, string> = {
  needs: "Needs you",
  on: "On",
  paused: "Paused",
};
const GROUP_ORDER: AutoGroup[] = ["needs", "on", "paused"];

/** The page's width, measured before it paints */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.getBoundingClientRect().width);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** On or off, as a switch the size of a finger */
function Switch({
  on,
  label,
  disabled,
  onChange,
}: {
  on: boolean;
  label: string;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!on);
      }}
      className="flex h-[44px] w-[52px] flex-none items-center justify-center disabled:opacity-50"
    >
      <span
        className={cn(
          "relative h-[24px] w-[40px] rounded-full transition-colors",
          on ? "bg-primary" : "bg-nx-b3"
        )}
      >
        <span
          className={cn(
            "absolute top-[2px] h-[20px] w-[20px] rounded-full bg-white shadow transition-[left]",
            on ? "left-[18px]" : "left-[2px]"
          )}
        />
      </span>
    </button>
  );
}

/**
 * Labs' Automations: every automation, what needs you first, with when it
 * runs next, its last run and a switch. Desktop: the list with the one
 * picked beside it (when wide enough). The open Duo: the list on the left
 * page, the automation on the right. A phone and the closed Duo: the list,
 * an automation on its own page
 */
export function AutomationsPage({
  page,
  view,
  onOpenSession,
}: PageProps<"automations">) {
  const layout = useRunsLayout();
  const { bar, mode } = layout;
  const { isTouch } = useViewport();
  const touch = isTouch || mode !== "desktop";
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const pages = useSpreadPages(ref, useSpreadFold());
  const world = useTodoWorld(view, onOpenSession);
  const tab = useTabMachineId() ?? HUB_TARGET;
  const query = useAutomations(true);
  const write = useHubWrite();
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [form, setForm] = useState<{ editing: Automation | null } | null>(null);

  const split = pages
    ? "spread"
    : mode === "desktop" && width >= 900
      ? "desk"
      : null;

  const list = query.data?.automations ?? [];
  const tz = query.data?.timeZone ?? "UTC";
  const now = Date.now();
  const subline = query.data ? automationsSubline(list, now, tz) : "";
  useEffect(() => {
    setMacPageDetail(subline || null);
    return () => setMacPageDetail(null);
  }, [subline]);

  const selected = page.automationId
    ? (list.find((a) => a.id === page.automationId) ?? null)
    : null;

  const whereName = (a: Automation) =>
    a.target === HERE
      ? world.hubName
      : (world.machineName(a.target) ?? "A linked machine");

  const call = async (
    id: string,
    path: string,
    method: "POST" | "PATCH" | "DELETE",
    body?: unknown
  ) => {
    setBusy(id);
    setLine(null);
    const result = await write(path, method, body);
    setBusy(null);
    if (!result.ok) setLine(result.line);
    return result.ok;
  };

  const toggle = (a: Automation, next: boolean) =>
    void call(a.id, `/api/automations/${a.id}`, "PATCH", { enabled: next });

  const openRun = (run: AutomationRun): (() => void) | null => {
    if (!run.sessionId) return null;
    const sessionId = run.sessionId;
    if (run.target === tab) {
      const session = view.sessions.find((s) => s.id === sessionId);
      return session ? () => onOpenSession(session) : null;
    }
    const target = run.target === HERE ? HUB_TARGET : run.target;
    const name =
      target === HUB_TARGET
        ? world.hubName
        : (world.machineName(target) ?? "A machine");
    return () =>
      openOnMachine(
        { target, name, kind: target === HUB_TARGET ? "server" : "mac" },
        { session: sessionId }
      );
  };

  const actionsFor = (a: Automation): AutomationActions => ({
    busy: busy === a.id,
    toggle: () => toggle(a, !a.enabled),
    tryOnce: () => void call(a.id, `/api/automations/${a.id}/run`, "POST", {}),
    edit: () => setForm({ editing: a }),
    remove: () =>
      void (async () => {
        const ok = await confirmAction({
          title: `Delete ${a.name}?`,
          message:
            "It stops running and its run history goes. Chats it started stay.",
          confirmLabel: "Delete",
          destructive: true,
        });
        if (!ok) return;
        if (await call(a.id, `/api/automations/${a.id}`, "DELETE"))
          showAutomationList();
      })(),
    openRun,
  });

  const newButton = (
    <button
      type="button"
      onClick={() => setForm({ editing: null })}
      className={cn(
        "pill pill-secondary inline-flex flex-none items-center gap-1.5 whitespace-nowrap",
        bar
          ? "h-[var(--nx-btn-sm)] px-2.5 text-[length:var(--nx-fs-sm)]"
          : "h-[38px] px-3.5 text-[14px]"
      )}
    >
      <Plus aria-hidden className="h-3.5 w-3.5" />
      New automation
    </button>
  );

  const back = layout.listBack && (
    <button
      type="button"
      onClick={() => runNav("back")}
      aria-label="Back"
      className="text-muted-foreground active:bg-accent -mb-2 -ml-2 flex h-[44px] w-[44px] flex-none items-center justify-center rounded-full"
    >
      <ChevronLeft className="h-5 w-5" />
    </button>
  );

  const header = bar ? (
    <header className="border-border flex h-[var(--nx-topbar)] flex-none items-center gap-2.5 overflow-hidden border-b px-3.5">
      <h1 className="flex-none text-[0.875rem] font-semibold">Automations</h1>
      <span className="text-nx-t3 min-w-0 truncate text-[length:var(--nx-fs-sm)]">
        {subline}
      </span>
      <span className="min-w-0 flex-1" />
      {newButton}
    </header>
  ) : (
    <header className="flex min-w-0 flex-none flex-col gap-3">
      {back}
      <div className="flex min-w-0 items-end gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="t-large">Automations</h1>
          <p className="text-muted-foreground min-h-[20px] truncate text-[14px]">
            {subline}
          </p>
        </div>
        {newButton}
      </div>
    </header>
  );

  const failed = query.error ? query.error.message : null;
  const notice = (failed || line) && (
    <p
      role="status"
      className="text-nx-bad px-1 text-[14px] [overflow-wrap:anywhere]"
    >
      {line ?? failed}
    </p>
  );
  const reading = query.isPending && !failed && (
    <p className="text-nx-t3 px-1 text-[15px]">Reading automations…</p>
  );

  const row = (a: Automation) => {
    const picked = !!split && page.automationId === a.id;
    const last = a.lastRun;
    return (
      <div
        key={a.id}
        data-automation-row={groupOf(a)}
        className={cn(
          "border-nx-ln flex min-h-[56px] min-w-0 items-center gap-1 rounded-[12px] border pl-3",
          picked ? "border-primary bg-nx-acbg" : "bg-nx-b2"
        )}
      >
        <button
          type="button"
          onClick={() => showAutomation(a.id, !!split)}
          aria-current={picked ? "true" : undefined}
          className="flex min-h-[56px] min-w-0 flex-1 flex-col justify-center py-2 text-left"
        >
          <span
            className={cn(
              "truncate font-medium",
              touch ? "text-[15px]" : "text-[length:var(--nx-fs)]"
            )}
          >
            {a.name}
          </span>
          <span className="text-nx-t3 truncate text-[13px]">
            {scheduleShort(a.schedule)} · {whereName(a)}
            {a.projectName ? ` · ${a.projectName}` : ""}
          </span>
          <span
            className={cn(
              "truncate text-[13px]",
              groupOf(a) === "needs" ? "text-nx-warn" : "text-nx-t2"
            )}
          >
            {groupOf(a) === "needs"
              ? a.pausedWhy
              : `Next: ${nextText(a, now, tz)}`}
            {last &&
              groupOf(a) !== "needs" &&
              ` · Last: ${whenText(last.startedAt, now, tz)}, ${last.line}`}
          </span>
        </button>
        <Switch
          on={a.enabled}
          label={a.enabled ? `Pause ${a.name}` : `Turn on ${a.name}`}
          disabled={busy === a.id}
          onChange={(next) => toggle(a, next)}
        />
      </div>
    );
  };

  const empty = query.data && list.length === 0 && (
    <div
      data-automations-empty
      className="flex min-w-0 flex-col items-start gap-2 px-1 py-4"
    >
      <CalendarClock aria-hidden className="text-nx-t3 h-6 w-6" />
      <p className="text-[15px] font-medium">No automations yet</p>
      <p className="text-nx-t2 max-w-[520px] text-[14px]">
        An automation starts a fresh chat on a schedule you set, here or on a
        linked machine, with what you write for it. It never runs in Full
        access.
      </p>
    </div>
  );

  const listView = (
    <div className="flex min-w-0 flex-col gap-4" data-automations-list>
      {query.data && (
        <ComingUpList
          automations={list}
          timeZone={tz}
          now={now}
          onPick={(id) => showAutomation(id, !!split)}
        />
      )}
      {GROUP_ORDER.map((g) => {
        const items = list.filter((a) => groupOf(a) === g);
        if (!items.length) return null;
        return (
          <section key={g} className="flex min-w-0 flex-col gap-2">
            <h2 className="text-nx-t3 px-1 text-[13px] font-medium">
              {GROUP_LABEL[g]} · {items.length}
            </h2>
            {items.map(row)}
          </section>
        );
      })}
      {empty}
      {query.data && list.length > 0 && (
        <p className="text-nx-t3 px-1 text-[13px]">
          This week: {query.data.week.started} started, {query.data.week.failed}{" "}
          failed, {query.data.week.skipped} skipped. Times are {tz}.
        </p>
      )}
    </div>
  );

  const detailOf = (
    a: Automation,
    onBack: (() => void) | undefined,
    pad: string
  ) => (
    <AutomationDetail
      key={a.id}
      automation={a}
      machineName={whereName(a)}
      timeZone={tz}
      actions={actionsFor(a)}
      touch={touch}
      onBack={onBack}
      pad={pad}
    />
  );
  const pick = (
    <div className="text-nx-t3 flex flex-1 items-center justify-center px-6 text-center text-[15px]">
      Pick an automation to see its runs, try it once or change it.
    </div>
  );

  let content: React.ReactNode;
  if (split === "spread" && pages) {
    content = (
      <div className="flex min-h-0 flex-1">
        <div
          className="flex min-h-0 flex-none flex-col gap-3 overflow-x-hidden overflow-y-auto overscroll-contain px-5 pt-5 pb-6"
          style={{ width: pages.left }}
        >
          {header}
          {notice}
          {reading}
          {listView}
        </div>
        <div aria-hidden style={{ width: pages.gutter }} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {selected ? detailOf(selected, undefined, "px-5 pt-5") : pick}
        </div>
      </div>
    );
  } else if (selected && split !== "desk") {
    content = detailOf(
      selected,
      layout.column ? undefined : showAutomationList,
      pagePad(mode)
    );
  } else if (mode === "desktop") {
    content = (
      <>
        {bar ? (
          header
        ) : (
          <div className={cn("flex-none pb-3", pagePad(mode))}>{header}</div>
        )}
        <div className="border-border flex min-h-0 flex-1 border-t">
          <div
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pb-6",
              bar ? "px-3 pt-3" : "px-6 pt-4"
            )}
          >
            {notice}
            {reading}
            <div className="max-w-[760px]">{listView}</div>
          </div>
          {selected && split === "desk" && (
            <aside
              aria-label="Automation"
              className="border-border flex min-h-0 w-[420px] flex-none flex-col border-l"
            >
              {detailOf(selected, showAutomationList, "px-5 pt-4")}
            </aside>
          )}
        </div>
      </>
    );
  } else {
    content = (
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto overscroll-contain pb-[calc(1.5rem+env(safe-area-inset-bottom))]",
          pagePad(mode)
        )}
      >
        {header}
        {notice}
        {reading}
        {listView}
      </div>
    );
  }

  return (
    <div
      ref={ref}
      data-automations-page={split ?? (selected ? "detail" : "list")}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {content}
      <AutomationForm
        open={!!form}
        editing={form?.editing ?? null}
        world={world}
        timeZone={tz}
        onClose={() => setForm(null)}
        onSaved={(a) => {
          if (!form?.editing) showAutomation(a.id, !!split);
        }}
      />
    </div>
  );
}
