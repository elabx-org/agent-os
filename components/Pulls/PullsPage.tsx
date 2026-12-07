"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, GitPullRequest } from "lucide-react";
import { useMachineSessions } from "@/components/Attention/RowMarks";
import { pagePad, useRunsLayout } from "@/components/Runs/layout";
import {
  useSpreadFold,
  useSpreadPages,
} from "@/components/views/SessionSpread";
import type { PageProps } from "@/components/WorkspacePage/pages";
import { usePulls } from "@/data/pulls";
import { useMachines, useTabMachineId } from "@/data/machines";
import { useViewport } from "@/hooks/useViewport";
import { HUB_TARGET } from "@/lib/machine-marker";
import { runNav } from "@/lib/nav-actions";
import { headerLine } from "@/lib/pulls/words";
import { serverNameOr } from "@/lib/server-name";
import { cn } from "@/lib/utils";
import { setMacPageDetail } from "@/stores/macHost";
import {
  groupRows,
  machineChatsByUrl,
  machineChoices,
  machinesLabel,
  notListedMachines,
  rowCounts,
  toRows,
  type PullFilter,
  type PullRow,
} from "./filters";
import { PullDetail } from "./PullDetail";
import {
  PlainLine,
  PullListBody,
  PullListHeader,
  type PullListModel,
} from "./PullList";
import { showPull } from "./nav";

const FILTER_KEY = "agentos:pulls-filter";

function savedFilter(): PullFilter {
  try {
    const raw = sessionStorage.getItem(FILTER_KEY);
    if (raw === "mine" || raw === "review" || raw === "failing") return raw;
  } catch {}
  return "all";
}

/** The clock ages are drawn against: each half minute */
function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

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

/** What the list shows: the hub's answer, the filters, linked machines' chats */
function usePullsModel(hub: { id: string; name: string }) {
  const result = usePulls();
  const { data: machines } = useMachines();
  const machineSessions = useMachineSessions();
  const [filter, setFilterState] = useState<PullFilter>(savedFilter);
  const [machine, setMachine] = useState<string | null>(null);
  const setFilter = (f: PullFilter) => {
    setFilterState(f);
    try {
      sessionStorage.setItem(FILTER_KEY, f);
    } catch {}
  };
  // A linked machine's chats count only by the exact pull request URL
  const machineChats = useMemo(
    () =>
      machineChatsByUrl(
        [...machineSessions.values()]
          .filter((r) => r.tag.target !== HUB_TARGET)
          .map((r) => ({
            machineId: r.tag.target,
            machineName: r.tag.name,
            machineKind: r.tag.kind,
            session: r.session,
          }))
      ),
    [machineSessions]
  );
  const data = result.data;
  const rows = useMemo(
    () => toRows(data?.state === "ok" ? data.pulls : [], machineChats),
    [data, machineChats]
  );
  const counts = data?.state === "ok" ? rowCounts(rows) : null;
  const choices = machineChoices(rows, hub);
  const groups =
    data?.state === "ok" ? groupRows(rows, data.repos, filter, machine) : [];
  const machineNames = (machines?.machines ?? [])
    .filter((m) => m.status === "approved")
    .map((m) => m.name);
  // What each linked machine said, when the server asked them
  const unread = data?.machines ? notListedMachines(data.machines) : null;
  const model: PullListModel = {
    data,
    error: result.error,
    pending: result.isPending,
    refreshing: result.refreshing || result.isFetching,
    refresh: () => void result.refresh(),
    filter,
    setFilter,
    machine: choices.some((c) => c.id === machine) ? machine : null,
    setMachine,
    choices,
    counts,
    groups,
    machineNames: unread ?? machineNames,
  };
  return { model, rows };
}

/**
 * Labs' Pull requests: every open pull request of this server's projects,
 * grouped by project, and one pull request beside the list (desktop, the
 * open Duo) or on its own page (a phone, the closed Duo)
 */
export function PullsPage({ page, view, onOpenSession }: PageProps<"pulls">) {
  const layout = useRunsLayout();
  const { bar, mode } = layout;
  const { isTouch } = useViewport();
  const tab = useTabMachineId();
  const { data: machines } = useMachines();
  const hubName = serverNameOr(machines?.serverName, "this server");
  const hub = useMemo(() => ({ id: HUB_TARGET, name: hubName }), [hubName]);
  const { model, rows } = usePullsModel(hub);
  const now = useClock();
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const pages = useSpreadPages(ref, useSpreadFold());
  const short = mode === "phone" || mode === "duo-closed";
  // Side by side: the open Duo's two pages, or a desktop page with room
  const split = pages
    ? "spread"
    : mode === "desktop" && width >= 880
      ? "desk"
      : null;
  const selected =
    page.repo && page.number ? { repo: page.repo, number: page.number } : null;
  const selectedKey = selected ? `${selected.repo}#${selected.number}` : null;

  // The Mac window's toolbar says the same under its title
  const summary =
    model.data?.state === "ok" && model.counts ? headerLine(model.counts) : "";
  useEffect(() => {
    setMacPageDetail(summary || null);
    return () => setMacPageDetail(null);
  }, [summary]);

  const open = (row: PullRow) =>
    showPull(row.item.repo, row.item.number, !!split);
  const rowOf = (repo: string, n: number) =>
    rows.find(
      (r) =>
        r.item.repo.toLowerCase() === repo.toLowerCase() && r.item.number === n
    ) ?? null;
  const projectOf = (repo: string) =>
    model.data?.repos.find((r) => r.slug.toLowerCase() === repo.toLowerCase())
      ?.label ?? null;

  const machineOf = (repo: string) => {
    const r = model.data?.repos.find(
      (k) => k.slug.toLowerCase() === repo.toLowerCase()
    );
    return r?.machine ? machinesLabel(r) : null;
  };

  const detail = (
    back: "bar" | "button" | null,
    pad: string,
    compact: boolean
  ) =>
    selected && (
      <PullDetail
        key={selectedKey}
        repo={selected.repo}
        number={selected.number}
        back={back}
        compact={compact}
        short={short}
        // A phone or either Duo display is a touch layout even where the
        // browser doesn't report a coarse pointer
        touch={isTouch || mode !== "desktop"}
        pad={pad}
        ctx={{
          view,
          onOpenSession,
          hubName,
          tabOnHub: !tab || tab === HUB_TARGET,
          machineChat:
            rowOf(selected.repo, selected.number)?.machineChat ?? null,
          project: projectOf(selected.repo),
          viewer: model.data?.viewer ?? null,
          machine: machineOf(selected.repo),
          openPulls: model.data?.state === "ok" ? model.data.pulls : [],
          openPull: (repo, n) => showPull(repo, n, !!split),
        }}
      />
    );

  const listBack = layout.listBack && (
    <button
      type="button"
      onClick={() => runNav("back")}
      aria-label="Back"
      className="text-muted-foreground active:bg-accent -mb-2 -ml-2 flex h-[44px] w-[44px] flex-none items-center justify-center rounded-full"
    >
      <ChevronLeft className="h-5 w-5" />
    </button>
  );

  // Only when there is one to pick: a list that couldn't be read says so itself
  const pick = !rows.length ? (
    <div className="flex-1" />
  ) : (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
      <span className="bg-foreground/[0.06] text-muted-foreground grid h-12 w-12 place-items-center rounded-full">
        <GitPullRequest aria-hidden className="h-6 w-6" />
      </span>
      <PlainLine className="text-[15px]">
        Pick a pull request to read its changes, threads and checks.
      </PlainLine>
    </div>
  );

  let content: React.ReactNode;
  if (split === "desk") {
    const columns = (
      <div className="flex min-h-0 flex-1">
        <div
          className={cn(
            "border-border flex min-h-0 w-[360px] flex-none flex-col overflow-y-auto overscroll-contain border-r pb-6",
            bar ? "px-2 pt-1" : "px-4 pt-2"
          )}
        >
          <PullListBody
            model={model}
            now={now}
            flat={bar}
            short={false}
            selected={selectedKey}
            onOpen={open}
          />
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {selected ? detail(null, "px-6 pt-5", bar) : pick}
        </div>
      </div>
    );
    content = bar ? (
      <>
        <PullListHeader model={model} now={now} bar short={false} />
        {columns}
      </>
    ) : (
      <>
        <div className={cn("flex-none pb-3", pagePad(mode))}>
          <PullListHeader model={model} now={now} bar={false} short={false} />
        </div>
        <div className="border-border flex min-h-0 flex-1 flex-col border-t">
          {columns}
        </div>
      </>
    );
  } else if (split === "spread" && pages) {
    content = (
      <div className="flex min-h-0 flex-1">
        <div
          className="flex min-h-0 flex-none flex-col gap-3 overflow-x-hidden overflow-y-auto overscroll-contain px-5 pt-5 pb-6"
          style={{ width: pages.left }}
        >
          <PullListHeader
            model={model}
            now={now}
            bar={false}
            short={false}
            tight
          />
          <PullListBody
            model={model}
            now={now}
            flat={false}
            short={false}
            selected={selectedKey}
            onOpen={open}
          />
        </div>
        <div aria-hidden style={{ width: pages.gutter }} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {selected ? detail(null, "px-5 pt-5", false) : pick}
        </div>
      </div>
    );
  } else if (selected) {
    content = detail(
      bar ? "bar" : layout.column ? null : "button",
      bar ? "px-4 pt-3" : pagePad(mode),
      bar
    );
  } else if (bar) {
    content = (
      <>
        <PullListHeader model={model} now={now} bar short={false} />
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-2 pt-1 pb-6">
          <PullListBody
            model={model}
            now={now}
            flat
            short={false}
            selected={null}
            onOpen={open}
          />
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
        <PullListHeader
          model={model}
          now={now}
          bar={false}
          short={short}
          back={listBack}
        />
        <PullListBody
          model={model}
          now={now}
          flat={false}
          short={short}
          selected={null}
          onOpen={open}
        />
      </div>
    );
  }

  return (
    <div
      ref={ref}
      data-pulls-page={split ?? (selected ? "detail" : "list")}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {content}
    </div>
  );
}
