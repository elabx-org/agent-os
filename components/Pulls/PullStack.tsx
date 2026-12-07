"use client";

import { ChevronRight, Layers } from "lucide-react";
import {
  STACK_SPLITS_LINE,
  STACK_TITLE,
  checksWords,
  placeText,
  reviewWords,
  stackHeader,
  stackRoleLine,
  stackRowLabel,
} from "@/lib/pulls/stack-words";
import type { PullStack, StackMember } from "@/lib/pulls/stacks";
import type { PullItem } from "@/lib/pulls/types";
import { cn } from "@/lib/utils";
import { SectionHead } from "./PullChecks";
import { Chip, type ChipTone } from "./PullRow";

const checksTone = (item: Pick<PullItem, "checks">): ChipTone =>
  item.checks.failed > 0
    ? "bad"
    : item.checks.running > 0
      ? "run"
      : item.checks.total > 0
        ? "ok"
        : "plain";

const reviewTone = (item: Pick<PullItem, "review">): ChipTone =>
  item.review === "approved"
    ? "ok"
    : item.review === "changes_requested"
      ? "warn"
      : "plain";

/**
 * The stack a pull request is in: every member bottom first with its
 * checks and review, this one marked; another opens on a press. Drawn only
 * when it is in a stack
 */
export function PullStackSection({
  stack,
  current,
  items,
  onOpen,
}: {
  stack: PullStack;
  /** This pull request's place */
  current: StackMember;
  /** The members as the list has them; this one as just read */
  items: Map<number, PullItem>;
  onOpen: (repo: string, n: number) => void;
}) {
  return (
    <section
      aria-label={`${STACK_TITLE}: ${stackHeader(stack)}`}
      data-pull-stack-section={`${stack.repo}#${stack.bottom}`}
      className="flex min-w-0 flex-col gap-2"
    >
      <SectionHead right={stackHeader(stack)}>
        <span className="inline-flex items-center gap-1.5">
          <Layers aria-hidden className="h-3.5 w-3.5 flex-none" />
          {STACK_TITLE}
        </span>
      </SectionHead>
      <ol className="flex min-w-0 flex-col gap-1">
        {stack.members.map((m) => {
          const item = items.get(m.number);
          if (!item) return null;
          const here = m.number === current.number;
          const review = reviewWords(item);
          const inner = (
            <>
              <span
                aria-hidden
                className={cn(
                  "grid h-6 min-w-6 flex-none place-items-center rounded-full px-1 text-[12px] font-semibold tabular-nums",
                  here
                    ? "bg-primary text-primary-foreground"
                    : "bg-foreground/[0.07] text-muted-foreground"
                )}
              >
                {m.level}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span className="text-muted-foreground flex-none tabular-nums">
                    #{item.number}
                  </span>
                  <span
                    className={cn("min-w-0 truncate", here && "font-semibold")}
                    title={item.title}
                  >
                    {item.title}
                  </span>
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-1">
                  {here && (
                    <Chip tone="ac" className="nx-desk:h-[18px] h-5">
                      This one
                    </Chip>
                  )}
                  {item.isDraft && (
                    <Chip tone="plain" className="nx-desk:h-[18px] h-5">
                      Draft
                    </Chip>
                  )}
                  <Chip
                    tone={checksTone(item)}
                    className="nx-desk:h-[18px] h-5"
                  >
                    {checksWords(item)}
                  </Chip>
                  {review && (
                    <Chip
                      tone={reviewTone(item)}
                      className="nx-desk:h-[18px] h-5"
                    >
                      {review}
                    </Chip>
                  )}
                </span>
              </span>
            </>
          );
          const row =
            "nx-desk:text-[length:var(--nx-fs-sm)] flex w-full min-w-0 items-start gap-2 rounded-[10px] px-1.5 py-1.5 text-left text-[14px]";
          return (
            <li
              key={m.number}
              className="min-w-0"
              style={{ paddingLeft: `${Math.min(m.level - 1, 4) * 10}px` }}
            >
              {here ? (
                <div
                  aria-current="true"
                  data-pull-stack-row={`${stack.repo}#${m.number}`}
                  data-pull-stack-place={placeText(m)}
                  data-current
                  className={cn(row, "bg-accent")}
                >
                  {inner}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpen(stack.repo, m.number)}
                  aria-label={stackRowLabel(item, m, false)}
                  data-pull-stack-row={`${stack.repo}#${m.number}`}
                  data-pull-stack-place={placeText(m)}
                  className={cn(row, "hover:bg-accent active:bg-accent")}
                >
                  {inner}
                  <ChevronRight
                    aria-hidden
                    className="text-muted-foreground mt-1 h-4 w-4 flex-none"
                  />
                </button>
              )}
            </li>
          );
        })}
      </ol>
      <p
        data-pull-stack-line
        className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] px-1 text-[13px] [overflow-wrap:anywhere]"
      >
        {stackRoleLine(stack, current)}
      </p>
      {stack.splits && (
        <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] px-1 text-[13px]">
          {STACK_SPLITS_LINE}
        </p>
      )}
    </section>
  );
}
