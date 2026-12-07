"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import { openOnMachine } from "@/components/Machines/useOtherMachinesNow";
import { ShimmeringLoader } from "@/components/ui/skeleton";
import type { ViewProps } from "@/components/views/types";
import { PullsError, usePullView } from "@/data/pulls";
import type { Session } from "@/lib/db";
import { HUB_TARGET } from "@/lib/machine-marker";
import {
  findStacks,
  mergeWait,
  stackPlace,
  type MergeWait,
  type PullStack,
  type StackMember,
} from "@/lib/pulls/stacks";
import type { PullItem, PullView } from "@/lib/pulls/types";
import {
  PAGE_TITLE,
  READING_PULL,
  SERVER_ERROR_LINE,
  partLine,
  stateWords,
  statusWord,
} from "@/lib/pulls/words";
import { cn } from "@/lib/utils";
import {
  TABS,
  agentName,
  chatStatusWords,
  onMachineWords,
  tabLabel,
  type MachineChat,
  type PullTab,
} from "./filters";
import { AutofixRow } from "./PullAutofix";
import { ChangesTab } from "./PullChanges";
import { Blockers, CheckSummary, ChecksTab, LocalRuns } from "./PullChecks";
import { Middle, NoteButton, PlainLine } from "./PullList";
import { PullActions } from "./PullActions";
import { PullStackSection } from "./PullStack";
import { OverviewTab, type ChatCard } from "./PullOverview";
import { Chip, statusTone } from "./PullRow";
import { ThreadsTab } from "./PullThreads";
import { showList } from "./nav";
import type { SendCtx } from "./SendBar";

export interface DetailCtx {
  view: ViewProps;
  onOpenSession: (session: Session) => void;
  hubName: string;
  tabOnHub: boolean;
  machineChat: MachineChat | null;
  /** The project's name, from the list */
  project: string | null;
  /** The signed-in GitHub user, from the list (approve and merge act as them) */
  viewer?: string | null;
  /** The linked machine the repository is known from, when only from one */
  machine?: string | null;
  /** Every open pull request in the list: its stack, if any, is found there */
  openPulls?: PullItem[];
  /** Open another pull request the way a row does */
  openPull?: (repo: string, n: number) => void;
}

interface StackCtx {
  /** Its stack and place; null when it is in none */
  at: { stack: PullStack; member: StackMember } | null;
  /** The members as the list has them, this one as just read */
  items: Map<number, PullItem>;
  /** The open pull request it goes into: Merge waits for it */
  waits: MergeWait | null;
}

/** Its stack from the list, with this pull request as just read */
function stackCtx(pv: PullView, list: PullItem[]): StackCtx {
  const { pull } = pv;
  const same = (p: PullItem) =>
    p.repo.toLowerCase() === pull.repo.toLowerCase() &&
    p.number === pull.number;
  const open = (pv.prState ?? "open") === "open";
  const rest = list.filter((p) => !same(p));
  const pulls = open ? [...rest, pull] : rest;
  const at = open
    ? stackPlace(findStacks(pulls), pull.repo, pull.number)
    : null;
  const items = new Map<number, PullItem>();
  if (at)
    for (const p of pulls)
      if (p.repo.toLowerCase() === at.stack.repo.toLowerCase())
        items.set(p.number, p);
  return { at, items, waits: open ? mergeWait(rest, pull) : null };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The chat behind it: this server's, else a linked machine's by its URL */
function chatCard(pv: PullView, ctx: DetailCtx): ChatCard | null {
  const chat = pv.pull.chat;
  // A linked machine's chat, matched by the server: its machine and Open chat
  if (chat && chat.machine.id !== HUB_TARGET) {
    return {
      name: chat.name,
      meta: `${chat.machine.name} · ${agentName(chat.agent)}`,
      open: () =>
        openOnMachine(
          { target: chat.machine.id, name: chat.machine.name, kind: "mac" },
          { session: chat.sessionId }
        ),
    };
  }
  if (chat) {
    const session = ctx.tabOnHub
      ? ctx.view.sessions.find((s) => s.id === chat.sessionId)
      : undefined;
    const status = chatStatusWords(
      ctx.tabOnHub
        ? ctx.view.sessionStatuses[chat.sessionId]?.status
        : undefined
    );
    return {
      name: chat.name,
      meta: capital(
        [ctx.hubName, agentName(chat.agent), status].filter(Boolean).join(" · ")
      ),
      open: session
        ? () => ctx.onOpenSession(session)
        : ctx.tabOnHub
          ? null
          : () =>
              openOnMachine(
                { target: HUB_TARGET, name: ctx.hubName, kind: "server" },
                { session: chat.sessionId }
              ),
    };
  }
  const m = ctx.machineChat;
  if (!m) return null;
  return {
    name: m.name,
    meta: `${m.machineName} · ${agentName(m.agent)}`,
    open: () =>
      openOnMachine(
        { target: m.machineId, name: m.machineName, kind: m.machineKind },
        { session: m.sessionId }
      ),
  };
}

function Tabs({
  tab,
  onTab,
  openThreads,
  compact,
  fill,
}: {
  tab: PullTab;
  onTab: (t: PullTab) => void;
  openThreads: number | null;
  compact: boolean;
  /** A phone or the closed Duo: four equal tabs across the width */
  fill: boolean;
}) {
  return (
    <div
      className={cn(
        "min-w-0 flex-none",
        !fill && "overflow-x-auto [scrollbar-width:none]"
      )}
    >
      <div
        role="tablist"
        aria-label="Pull request"
        className={cn(
          "flex-none gap-0.5",
          fill ? "grid w-full grid-cols-4" : "flex w-max",
          compact
            ? "bg-nx-b2 rounded-[16px] p-[3px]"
            : "seg bg-foreground/[0.06] [&>button]:h-[38px] [&>button]:whitespace-nowrap",
          fill && "[&>button]:min-w-0 [&>button]:px-1"
        )}
      >
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            aria-pressed={tab === t}
            data-pull-tab-button={t}
            onClick={() => onTab(t)}
            className={cn(
              compact &&
                "text-nx-t2 aria-selected:bg-nx-b4 aria-selected:text-foreground h-6 rounded-[13px] px-3 text-[length:var(--nx-fs)] font-medium whitespace-nowrap"
            )}
          >
            {tabLabel(t, openThreads)}
          </button>
        ))}
      </div>
    </div>
  );
}

function Header({
  pv,
  project,
  machine,
  short,
}: {
  pv: PullView;
  project: string | null;
  machine: string | null;
  short: boolean;
}) {
  const { pull } = pv;
  const word = statusWord(pull);
  // A word the meta line already shows isn't said twice
  const states = stateWords(pull).filter((s) => s !== word);
  return (
    <header className="flex min-w-0 flex-none flex-col gap-1.5">
      <div className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px]">
        <span className="min-w-0 truncate">{project ?? pull.repo}</span>
        {machine && <Chip tone="plain">{onMachineWords(machine)}</Chip>}
        <span aria-hidden>·</span>
        <span className="flex-none tabular-nums">#{pull.number}</span>
        {word && (
          <>
            <span aria-hidden>·</span>
            <Chip tone={statusTone(word)}>{word}</Chip>
          </>
        )}
      </div>
      <h2
        className={cn(
          "font-semibold [overflow-wrap:anywhere]",
          short
            ? "text-[20px] leading-tight"
            : "nx-desk:text-[1.05rem] text-[22px] leading-snug"
        )}
      >
        {pull.title}
      </h2>
      <div className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-1 text-[13px]">
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {`${pull.base} ← ${pull.branch}`}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span>
            Opened by{" "}
            <span className="text-foreground font-medium">{pull.author}</span>
          </span>
          {states.map((s) => (
            <Chip key={s} tone={statusTone(s)}>
              {s}
            </Chip>
          ))}
        </span>
        {pull.url && (
          <a
            href={pull.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-nx-ac2 -my-2 inline-flex min-h-[38px] flex-none items-center gap-1 font-medium hover:underline"
          >
            Open on GitHub
            <ExternalLink aria-hidden className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
    </header>
  );
}

function Loading() {
  return (
    <div aria-busy className="flex flex-col gap-3 pt-2">
      <PlainLine>{READING_PULL}</PlainLine>
      <ShimmeringLoader className="h-3 w-1/3" />
      <ShimmeringLoader className="h-5 w-3/4" />
      <ShimmeringLoader className="h-3 w-1/2" />
      <ShimmeringLoader className="mt-3 h-24 w-full" />
    </div>
  );
}

/**
 * The page's padding, carried out to the edges by the sticky tabs: a
 * sticky top sits under the scroller's own top padding, so it is pulled up
 * by as much
 */
function stickyEdge(pad: string): string {
  const top = /\bpt-\[18px\]/.test(pad)
    ? "-top-[18px]"
    : /\bpt-5\b/.test(pad)
      ? "-top-5"
      : "top-0";
  if (/\bpl-5\b/.test(pad) && /\bpr-2\b/.test(pad))
    return `${top} -ml-5 -mr-2 pl-5 pr-2`;
  if (/\bpx-5\b/.test(pad)) return `${top} -mx-5 px-5`;
  if (/\bpx-6\b/.test(pad)) return `${top} -mx-6 px-6`;
  return top;
}

/**
 * One pull request: its header, then Overview, Changes, Threads and
 * Checks. Where the pane is wide, "Not ready to merge" and the two check
 * lists sit in a column on the right; else they stack in Overview
 */
export function PullDetail({
  repo,
  number,
  ctx,
  back,
  compact,
  short,
  touch,
  pad,
}: {
  repo: string;
  number: number;
  ctx: DetailCtx;
  /** The pane's own way back to the list, or null where a column holds it */
  back: "bar" | "button" | null;
  /** The new look's compact desktop */
  compact: boolean;
  /** A phone or the closed Duo */
  short: boolean;
  touch: boolean;
  /** The pane's padding */
  pad: string;
}) {
  const { data, error, isPending, refetch } = usePullView(repo, number);
  const [tab, setTab] = useState<PullTab>("overview");
  const [now] = useState(() => Date.now());
  const toList = showList;

  const backBar =
    back === "bar" ? (
      <header className="border-border flex h-[var(--nx-topbar)] flex-none items-center gap-2.5 overflow-hidden border-b px-3.5">
        <button
          type="button"
          onClick={toList}
          aria-label="Back to pull requests"
          className="text-muted-foreground hover:bg-accent grid h-[30px] w-[30px] flex-none place-items-center rounded-[8px]"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <button
          type="button"
          onClick={toList}
          className="text-muted-foreground flex-none text-[length:var(--nx-fs)] hover:underline"
        >
          {PAGE_TITLE}
        </button>
        <ChevronRight
          aria-hidden
          className="text-muted-foreground h-3.5 w-3.5 flex-none"
        />
        <span className="min-w-0 flex-shrink truncate text-[0.875rem] font-semibold">
          {data?.state === "ok" ? data.pull.title : `#${number}`}
        </span>
      </header>
    ) : null;
  const backButton =
    back === "button" ? (
      <button
        type="button"
        onClick={toList}
        aria-label="Back to pull requests"
        className="text-muted-foreground active:bg-accent -mb-1 -ml-2 flex h-[44px] w-[44px] flex-none items-center justify-center rounded-full"
      >
        <ChevronLeft className="h-5 w-5" />
      </button>
    ) : null;

  let body: React.ReactNode;
  if (isPending) body = <Loading />;
  else if (!data)
    body = (
      <Middle>
        <PlainLine className="text-[15px]">
          {error instanceof PullsError ? error.line : SERVER_ERROR_LINE}
        </PlainLine>
        <NoteButton onClick={() => void refetch()}>Try again</NoteButton>
      </Middle>
    );
  else if (data.state !== "ok")
    body = (
      <Middle>
        <PlainLine className="text-[15px]">
          {partLine(data.state, "this pull request")}
        </PlainLine>
        <NoteButton onClick={() => void refetch()}>Try again</NoteButton>
      </Middle>
    );
  else {
    const pv = data;
    const send: SendCtx = {
      pull: pv.pull,
      machineChat: ctx.machineChat,
      tabOnHub: ctx.tabOnHub,
      hubName: ctx.hubName,
      sessions: ctx.tabOnHub ? ctx.view.sessions : [],
      openChat: ctx.onOpenSession,
    };
    const narrowOnly = "@min-[680px]:hidden";
    const st = stackCtx(pv, ctx.openPulls ?? []);
    const openPull = ctx.openPull ?? (() => {});
    const stackSection = st.at && (
      <PullStackSection
        stack={st.at.stack}
        current={st.at.member}
        items={st.items}
        onOpen={openPull}
      />
    );
    // Approve and merge: the owner's, with the Labs flag on (this page is)
    const actions = (
      <PullActions
        pv={pv}
        hubName={ctx.hubName}
        viewer={ctx.viewer ?? null}
        now={now}
        waits={st.waits}
        onOpenPull={ctx.openPull}
      />
    );
    const content =
      tab === "overview" ? (
        <OverviewTab
          view={pv}
          chat={chatCard(pv, ctx)}
          now={now}
          side={{
            top: (
              <div className={cn("flex min-w-0 flex-col gap-5", narrowOnly)}>
                {stackSection}
                <Blockers view={pv} />
              </div>
            ),
            bottom: (
              <div className={cn("flex min-w-0 flex-col gap-5", narrowOnly)}>
                <CheckSummary view={pv} touch={touch} />
                <AutofixRow view={pv} hubName={ctx.hubName} />
                <LocalRuns view={pv} touch={touch} />
                {actions}
              </div>
            ),
          }}
        />
      ) : tab === "changes" ? (
        <ChangesTab view={pv} wrap={short} touch={touch} />
      ) : tab === "threads" ? (
        <ThreadsTab view={pv} send={send} now={now} touch={touch} />
      ) : (
        <ChecksTab view={pv} send={send} touch={touch} />
      );
    body = (
      <>
        <Header
          pv={pv}
          project={ctx.project}
          machine={ctx.machine ?? null}
          short={short}
        />
        <div
          className={cn(
            short && "bg-background sticky z-10 -mt-2 py-2",
            short && stickyEdge(pad)
          )}
          data-pull-tabs
        >
          <Tabs
            tab={tab}
            onTab={setTab}
            openThreads={pv.threads?.open ?? null}
            compact={compact}
            fill={short}
          />
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-6 @min-[680px]:grid-cols-[minmax(0,1fr)_260px] @min-[1000px]:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0">{content}</div>
          <aside
            aria-label="Merge and checks"
            className="border-border hidden min-w-0 flex-col gap-5 border-l pl-5 @min-[680px]:flex"
          >
            {stackSection}
            <Blockers view={pv} />
            {tab !== "checks" && <CheckSummary view={pv} touch={touch} />}
            {tab !== "checks" && <AutofixRow view={pv} hubName={ctx.hubName} />}
            {tab !== "checks" && <LocalRuns view={pv} touch={touch} />}
            {actions}
          </aside>
        </div>
      </>
    );
  }

  return (
    <div
      data-pull-detail={`${repo}#${number}`}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {backBar}
      <div
        className={cn(
          "@container flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain pb-[calc(1.5rem+env(safe-area-inset-bottom))]",
          pad
        )}
      >
        {backButton}
        {body}
      </div>
    </div>
  );
}
