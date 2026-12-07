"use client";

import { GitPullRequest, Layers } from "lucide-react";
import { ShimmeringLoader } from "@/components/ui/skeleton";
import { PullsError } from "@/data/pulls";
import { stackHeader, stackInto } from "@/lib/pulls/stack-words";
import type { PullCounts, PullsResponse } from "@/lib/pulls/types";
import {
  LOADING_LINE,
  NOTHING_READ_LINE,
  PAGE_TITLE,
  REFRESH_LABEL,
  SERVER_ERROR_LINE,
  TRY_AGAIN_LABEL,
  headerLine,
  machineNoteLines,
  noteLines,
  pageLine,
} from "@/lib/pulls/words";
import { cn } from "@/lib/utils";
import { openSettings } from "@/stores/settingsPage";
import {
  nothingLine,
  nothingRead,
  onMachineWords,
  showMachineMenu,
  updatedLine,
  type PullBlock,
  type PullFilter,
  type PullGroup,
  type PullRow as Row,
} from "./filters";
import { MachineMenu, PullSegments, RefreshButton } from "./PullFilters";
import { PullRow } from "./PullRow";

/** What the list is drawn from (PullsPage's usePullsModel) */
export interface PullListModel {
  data: PullsResponse | undefined;
  error: unknown;
  pending: boolean;
  refreshing: boolean;
  refresh: () => void;
  filter: PullFilter;
  setFilter: (f: PullFilter) => void;
  machine: string | null;
  setMachine: (id: string | null) => void;
  choices: { id: string; name: string }[];
  counts: PullCounts | null;
  groups: PullGroup[];
  /** Approved linked machines: their own projects aren't read here */
  machineNames: string[];
}

export function Middle({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
      {children}
    </div>
  );
}

export function PlainLine({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <p
      className={cn(
        "text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[14px] leading-relaxed [overflow-wrap:anywhere]",
        className
      )}
    >
      {children}
    </p>
  );
}

export function NoteButton({
  onClick,
  children,
}: {
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="pill pill-secondary nx-desk:h-[30px] nx-desk:text-[length:var(--nx-fs)] h-[38px] px-4 text-[14px]"
    >
      {children}
    </button>
  );
}

/** A line saying why a part isn't shown, and Try again */
export function Retry({ line, retry }: { line: string; retry: () => void }) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-2 px-1">
      <PlainLine>{line}</PlainLine>
      <NoteButton onClick={retry}>{TRY_AGAIN_LABEL}</NoteButton>
    </div>
  );
}

function Skeleton({ flat }: { flat: boolean }) {
  return (
    <div
      aria-busy
      aria-label={LOADING_LINE}
      className="flex flex-col gap-1.5"
      data-pulls-loading
    >
      <PlainLine className="px-1 pb-1">{LOADING_LINE}</PlainLine>
      {Array.from({ length: 5 }, (_, i) => (
        <div
          key={i}
          className={cn(
            "flex items-center gap-3 px-3 py-2.5",
            flat ? "min-h-[44px]" : "bg-card min-h-[56px] rounded-2xl"
          )}
        >
          <ShimmeringLoader
            className="h-[18px] w-[18px] rounded-full"
            delayIndex={i}
          />
          <div className="flex flex-1 flex-col gap-1.5">
            <ShimmeringLoader className="h-3.5 w-3/5" delayIndex={i} />
            <ShimmeringLoader className="h-3 w-1/4" delayIndex={i} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The title, its line, Refresh, the filters and the machine menu */
export function PullListHeader({
  model,
  now,
  bar,
  short,
  tight = false,
  back,
}: {
  model: PullListModel;
  now: number;
  /** The new look's compact desktop: one 46px bar */
  bar: boolean;
  /** A phone or the closed Duo */
  short: boolean;
  /** A narrow page (the open Duo's left): Refresh as an icon, the time under */
  tight?: boolean;
  /** The page's own Back, where no column or sidebar holds one */
  back?: React.ReactNode;
}) {
  const { data } = model;
  const ok = data?.state === "ok";
  // Nothing was read: no "Nothing needs you", no "Updated"
  const unread = !!data && ok && nothingRead(data);
  const segments = ok && (
    <PullSegments
      value={model.filter}
      counts={model.counts}
      onChange={model.setFilter}
      compact={bar}
      short={short}
    />
  );
  const menu = ok && showMachineMenu(model.choices) && (
    <MachineMenu
      value={model.machine}
      choices={model.choices}
      onChange={model.setMachine}
      compact={bar}
    />
  );
  // Only for a list that was read: a refusal is not news from GitHub
  const updated =
    data?.state === "ok" && !unread ? updatedLine(data.fetchedAt, now) : null;
  const refresh = (
    <RefreshButton
      busy={model.refreshing}
      onClick={model.refresh}
      compact={bar}
      iconOnly={short || tight}
    />
  );
  if (bar)
    return (
      <header className="border-border flex h-[var(--nx-topbar)] flex-none items-center gap-2.5 overflow-hidden border-b px-3.5">
        {back}
        <h1 className="flex-none text-[0.875rem] font-semibold">
          {PAGE_TITLE}
        </h1>
        <div className="ml-1.5 min-w-0 overflow-x-auto [scrollbar-width:none]">
          {segments}
        </div>
        <span className="min-w-0 flex-1" />
        {menu}
        {updated && (
          <span
            data-pulls-updated
            className="text-muted-foreground hidden flex-none text-[length:var(--nx-fs-sm)] min-[1200px]:inline"
          >
            {updated}
          </span>
        )}
        {refresh}
      </header>
    );
  return (
    <header className="flex min-w-0 flex-none flex-col gap-3">
      {back}
      <div className="flex min-w-0 items-end gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="t-large">{PAGE_TITLE}</h1>
          <p className="text-muted-foreground min-h-[20px] truncate text-[14px]">
            {ok && !unread ? headerLine(model.counts ?? data.counts) : ""}
          </p>
        </div>
        <div className="flex flex-none items-center gap-2 pb-0.5">
          {updated && !short && !tight && (
            <span
              data-pulls-updated
              className="text-muted-foreground text-[13px]"
            >
              {updated}
            </span>
          )}
          {refresh}
        </div>
      </div>
      {(short || tight) && updated && (
        <p
          data-pulls-updated
          className="text-muted-foreground -mt-2 text-[13px]"
        >
          {updated}
        </p>
      )}
      {ok && (
        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
            <div className="w-max">{segments}</div>
          </div>
          {menu}
        </div>
      )}
    </header>
  );
}

/** Why there's no list: the server's own line, and what to do */
function Failure({ error, refresh }: { error: unknown; refresh: () => void }) {
  const status = error instanceof PullsError ? error.status : 0;
  const line = error instanceof PullsError ? error.line : SERVER_ERROR_LINE;
  return (
    <Middle>
      <PlainLine className="text-[15px]">{line}</PlainLine>
      {status === 404 ? (
        <NoteButton onClick={() => openSettings("labs")}>Open Labs</NoteButton>
      ) : (
        <NoteButton onClick={refresh}>Refresh</NoteButton>
      )}
    </Middle>
  );
}

const rowKey = (row: Row) => `${row.item.repo}#${row.item.number}`;

/**
 * A stack's rows together: "Stack of 3 · into main", then each kept row
 * bottom first with its place, on a rail that holds them together
 */
function StackBlock({
  block,
  now,
  flat,
  short,
  selected,
  onOpen,
}: {
  block: Extract<PullBlock, { kind: "stack" }>;
  now: number;
  flat: boolean;
  short: boolean;
  selected: string | null;
  onOpen: (row: Row) => void;
}) {
  const { stack } = block;
  const header = stackHeader(stack);
  return (
    <section
      aria-label={`${header}, ${stackInto(stack)}`}
      data-pull-stack={`${stack.repo}#${stack.bottom}`}
      data-pull-stack-size={stack.members.length}
      className="flex min-w-0 flex-col gap-1"
    >
      <h3
        data-pull-stack-head
        className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] flex min-w-0 items-center gap-1.5 px-1 pt-1 text-[13px]"
      >
        <Layers aria-hidden className="h-3.5 w-3.5 flex-none" />
        <span className="text-foreground flex-none font-semibold">
          {header}
        </span>
        <span aria-hidden className="flex-none">
          ·
        </span>
        <span className="min-w-0 truncate" title={stack.base}>
          {stackInto(stack)}
        </span>
      </h3>
      <ul
        className={cn(
          "border-border ml-2 flex min-w-0 flex-col border-l-2 pl-2",
          flat ? "gap-px" : "gap-1.5"
        )}
      >
        {block.rows.map(({ row, member }) => {
          const key = rowKey(row);
          return (
            <li key={key} className="min-w-0">
              <PullRow
                row={row}
                now={now}
                flat={flat}
                short={short}
                selected={selected?.toLowerCase() === key.toLowerCase()}
                onOpen={onOpen}
                place={member}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The groups and their rows, or the line that stands in for them */
export function PullListBody({
  model,
  now,
  flat,
  short,
  selected,
  onOpen,
}: {
  model: PullListModel;
  now: number;
  flat: boolean;
  short: boolean;
  /** "owner/name#n" of the pull request open beside the list */
  selected: string | null;
  onOpen: (row: Row) => void;
}) {
  const { data } = model;
  if (model.pending) return <Skeleton flat={flat} />;
  if (!data) return <Failure error={model.error} refresh={model.refresh} />;
  const whole = pageLine(data.state);
  if (whole)
    return (
      <Middle>
        <span className="bg-foreground/[0.06] text-muted-foreground grid h-12 w-12 place-items-center rounded-full">
          <GitPullRequest aria-hidden className="h-6 w-6" />
        </span>
        <PlainLine className="max-w-[440px] text-[15px]">{whole}</PlainLine>
        <NoteButton onClick={model.refresh}>
          {model.refreshing ? "Refreshing…" : REFRESH_LABEL}
        </NoteButton>
      </Middle>
    );
  // With the machines' own word: why each one's projects aren't listed
  const notes = data.machines
    ? [...noteLines(data.notes, []), ...machineNoteLines(data.machines)]
    : noteLines(data.notes, model.machineNames);
  const anyRows = model.groups.some((g) => g.rows.length > 0);
  return (
    <div data-pulls-list className="flex min-w-0 flex-col">
      {!anyRows && (
        <Middle>
          <span className="bg-foreground/[0.06] text-muted-foreground grid h-12 w-12 place-items-center rounded-full">
            <GitPullRequest aria-hidden className="h-6 w-6" />
          </span>
          <PlainLine className="text-[15px]">
            {model.filter === "all" && model.groups.some((g) => g.line)
              ? NOTHING_READ_LINE
              : nothingLine(model.filter)}
          </PlainLine>
          {model.filter === "all" && model.groups.some((g) => g.retry) && (
            <NoteButton onClick={model.refresh}>
              {model.refreshing ? "Refreshing…" : REFRESH_LABEL}
            </NoteButton>
          )}
          {model.filter !== "all" && (
            <NoteButton onClick={() => model.setFilter("all")}>
              Show all
            </NoteButton>
          )}
        </Middle>
      )}
      {model.groups.map((g) => (
        <section key={g.slug} aria-label={g.label} className="flex flex-col">
          <h2 className="text-muted-foreground nx-desk:px-2.5 nx-desk:text-[length:var(--nx-fs-xs)] flex min-w-0 items-baseline gap-2 px-1 pt-3 pb-1.5 text-[13px] font-semibold">
            <span className="min-w-0 flex-shrink truncate">{g.label}</span>
            {g.sub && (
              <span className="min-w-0 flex-shrink truncate font-normal">
                {g.sub}
              </span>
            )}
            {g.machine && (
              <span
                data-pull-group-machine
                className="bg-foreground/[0.07] nx-desk:text-[length:var(--nx-fs-xs)] max-w-[50%] flex-none self-center truncate rounded-full px-2 py-px text-[12px] font-medium"
              >
                {onMachineWords(g.machine)}
              </span>
            )}
            <span className="flex-1" />
            {g.rows.length > 0 && (
              <span className="flex-none font-normal tabular-nums">
                {g.rows.length}
              </span>
            )}
          </h2>
          {g.line && (
            <PlainLine className="nx-desk:px-2.5 px-1 pb-1">{g.line}</PlainLine>
          )}
          {g.retry && anyRows && (
            <div className="nx-desk:px-2.5 px-1 pb-1">
              <NoteButton onClick={model.refresh}>
                {model.refreshing ? "Refreshing…" : REFRESH_LABEL}
              </NoteButton>
            </div>
          )}
          {g.rows.length > 0 && (
            <ul className={cn("flex flex-col", flat ? "gap-px" : "gap-1.5")}>
              {g.blocks.map((b) => {
                if (b.kind === "row") {
                  const key = rowKey(b.row);
                  return (
                    <li key={key} className="min-w-0">
                      <PullRow
                        row={b.row}
                        now={now}
                        flat={flat}
                        short={short}
                        selected={selected?.toLowerCase() === key.toLowerCase()}
                        onOpen={onOpen}
                      />
                    </li>
                  );
                }
                return (
                  <li
                    key={`stack:${b.stack.repo}#${b.stack.bottom}`}
                    className="min-w-0"
                  >
                    <StackBlock
                      block={b}
                      now={now}
                      flat={flat}
                      short={short}
                      selected={selected}
                      onOpen={onOpen}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
      {notes.length > 0 && (
        <div className="flex flex-col gap-1 pt-4" data-pulls-notes>
          {notes.map((n) => (
            <PlainLine key={n} className="nx-desk:px-2.5 px-1 text-[13px]">
              {n}
            </PlainLine>
          ))}
        </div>
      )}
    </div>
  );
}
