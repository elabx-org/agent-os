"use client";

import { Check, GitPullRequest, X } from "lucide-react";
import { AUTOFIX_CHIP } from "@/lib/pulls/autofix-rules";
import { placeText, placeWords } from "@/lib/pulls/stack-words";
import type { StackMember } from "@/lib/pulls/stacks";
import { statusWord } from "@/lib/pulls/words";
import { cn } from "@/lib/utils";
import {
  ageText,
  phoneMeta,
  pullMark,
  rowLabel,
  rowTag,
  type PullMarkState,
  type PullRow as Row,
} from "./filters";

const MARK_WORD: Record<PullMarkState, string> = {
  failed: "A check failed",
  running: "Checks running",
  draft: "Draft",
  passed: "Passing",
  open: "Open",
};

/**
 * A pull request's state as a round mark: a shape and a colour, and the
 * words for a screen reader. Failing a cross, running a turning ring
 * (still with reduced motion), a draft a dashed ring, passing a tick,
 * otherwise the pull request sign
 */
export function PullMark({
  state,
  className,
}: {
  state: PullMarkState;
  className?: string;
}) {
  const base = cn(
    "relative grid h-[18px] w-[18px] flex-none place-items-center rounded-full nx-desk:h-4 nx-desk:w-4",
    className
  );
  const icon = "h-[11px] w-[11px] nx-desk:h-[10px] nx-desk:w-[10px]";
  const word = <span className="sr-only">{MARK_WORD[state]}</span>;
  switch (state) {
    case "failed":
      return (
        <span className={cn(base, "bg-nx-bad-bg text-nx-bad")}>
          <X aria-hidden className={icon} strokeWidth={3} />
          {word}
        </span>
      );
    case "passed":
      return (
        <span className={cn(base, "bg-nx-ok-bg text-nx-ok")}>
          <Check aria-hidden className={icon} strokeWidth={3} />
          {word}
        </span>
      );
    case "running":
      return (
        <span className={base}>
          <span
            aria-hidden
            className="border-nx-run-bg border-t-nx-run border-r-nx-run absolute inset-0 rounded-full border-2 motion-safe:animate-spin"
          />
          {word}
        </span>
      );
    case "draft":
      return (
        <span className={base}>
          <span
            aria-hidden
            className="border-nx-q absolute inset-0 rounded-full border-[1.5px] border-dashed"
          />
          {word}
        </span>
      );
    case "open":
      return (
        <span
          className={cn(base, "bg-foreground/[0.07] text-muted-foreground")}
        >
          <GitPullRequest aria-hidden className={icon} strokeWidth={2.5} />
          {word}
        </span>
      );
  }
}

export type ChipTone = "ac" | "bad" | "run" | "warn" | "ok" | "plain";

const TONE: Record<ChipTone, string> = {
  ac: "bg-nx-acbg text-nx-ac2",
  bad: "bg-nx-bad-bg text-nx-bad",
  run: "bg-nx-run-bg text-nx-run",
  warn: "bg-nx-warn-bg text-nx-warn",
  ok: "bg-nx-ok-bg text-nx-ok",
  plain: "bg-foreground/[0.07] text-muted-foreground",
};

/** A word on a tinted pill; the word always says it, the tint only helps */
export function Chip({
  tone,
  children,
  className,
}: {
  tone: ChipTone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "nx-desk:h-5 nx-desk:text-[length:var(--nx-fs-xs)] inline-flex h-[22px] max-w-full flex-none items-center truncate rounded-full px-2 text-[12px] font-medium whitespace-nowrap",
        TONE[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

/** The tint for a row's status word */
export function statusTone(word: string | null): ChipTone {
  if (!word) return "plain";
  if (word.includes("failing")) return "bad";
  if (word === "Checks running") return "run";
  if (word === "Changes requested") return "warn";
  if (word === "Approved") return "ok";
  return "plain";
}

export const tagTone = (tag: string | null): ChipTone =>
  tag === "Yours" ? "ac" : "warn";

/**
 * One pull request in the list. Wide: the title, "#212 · branch", then its
 * tag and status on chips, and its age. A phone: the title, one meta line
 * ("#210 · approved · 3h") and its tag
 */
export function PullRow({
  row,
  now,
  flat,
  short,
  selected,
  onOpen,
  place = null,
}: {
  row: Row;
  now: number;
  /** The compact desktop's flat rows; else cards */
  flat: boolean;
  /** A phone or the closed Duo: one meta line */
  short: boolean;
  selected: boolean;
  onOpen: (row: Row) => void;
  /** Its place in a stack, bottom first */
  place?: Pick<StackMember, "level" | "top"> | null;
}) {
  const { item } = row;
  const tag = rowTag(row);
  const word = statusWord(item);
  const placeChip = place && (
    <span
      data-pull-place={placeText(place)}
      aria-hidden
      className="bg-foreground/[0.07] text-muted-foreground flex-none rounded-full px-1.5 text-[length:max(0.85em,11px)] font-medium whitespace-nowrap tabular-nums"
    >
      {placeText(place)}
    </span>
  );
  return (
    <button
      type="button"
      onClick={() => onOpen(row)}
      aria-label={
        place
          ? `${rowLabel(row, now)}, ${placeWords(place)}`
          : rowLabel(row, now)
      }
      aria-current={selected ? "true" : undefined}
      data-pull-row={`${item.repo}#${item.number}`}
      className={cn(
        "flex w-full min-w-0 items-center gap-3 text-left",
        flat
          ? "hover:bg-nx-b3 aria-[current]:bg-nx-b3 min-h-[44px] rounded-[8px] px-2.5 py-1.5 text-[length:var(--nx-fs)] focus-visible:outline-offset-[-2px]"
          : "bg-card hover:bg-accent active:bg-accent aria-[current]:bg-accent aria-[current]:ring-primary/40 min-h-[56px] rounded-2xl px-3.5 py-2.5 text-[15px] aria-[current]:ring-1"
      )}
    >
      <PullMark state={pullMark(item)} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="min-w-0 truncate font-medium" title={item.title}>
          {item.title}
        </span>
        {short ? (
          <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-[13px]">
            {placeChip}
            <span className="min-w-0 truncate">{phoneMeta(row, now)}</span>
          </span>
        ) : (
          <>
            <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-[length:max(0.85em,11px)]">
              {placeChip}
              <span className="flex-none tabular-nums">#{item.number}</span>
              <span aria-hidden>·</span>
              <span className="min-w-0 truncate" title={item.branch}>
                {item.branch}
              </span>
            </span>
            {(tag || word || item.autofix) && (
              <span className="flex min-w-0 flex-wrap items-center gap-1.5 pt-0.5">
                {tag && <Chip tone={tagTone(tag)}>{tag}</Chip>}
                {word && <Chip tone={statusTone(word)}>{word}</Chip>}
                {item.autofix && <Chip tone="plain">{AUTOFIX_CHIP}</Chip>}
              </span>
            )}
          </>
        )}
      </span>
      {short ? (
        tag === "Yours" ? (
          <Chip tone="ac">Yours</Chip>
        ) : tag && word ? (
          // The meta line says the status, so the request goes here
          <Chip tone="warn">Review</Chip>
        ) : null
      ) : (
        <span className="text-muted-foreground flex-none self-start pt-0.5 text-[length:max(0.85em,11px)] tabular-nums">
          {ageText(item.updatedAt, now)}
        </span>
      )}
    </button>
  );
}
