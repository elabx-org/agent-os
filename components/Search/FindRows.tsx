"use client";

import {
  ChevronDown,
  GitPullRequest,
  ListTodo,
  Timer,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { Avatar, agentAvatar } from "@/components/a/Avatar";
import { RunMark } from "@/components/Runs/RunMark";
import { termRanges } from "@/lib/search/highlight";
import { cn } from "@/lib/utils";
import { Highlight } from "./Highlight";
import {
  findRowMeta,
  findRowTitle,
  rowMachine,
  type FindRow,
} from "./find-sources";

const ROW_ICON: Partial<Record<FindRow["kind"], LucideIcon>> = {
  pull: GitPullRequest,
  todo: ListTodo,
  automation: Timer,
  pipeline: Workflow,
};

/** The leading mark: a run's state, a chat's agent, else the kind's icon */
function Lead({ row }: { row: FindRow }) {
  if (row.kind === "run")
    return (
      <span className="nx-desk:h-6 nx-desk:w-6 flex h-[30px] w-[30px] flex-none items-center justify-center">
        <RunMark state={row.run.state} />
      </span>
    );
  if (row.kind === "elsewhere")
    return <Avatar {...agentAvatar(row.session.agent_type)} size="sm" />;
  const Icon = ROW_ICON[row.kind] ?? Workflow;
  return (
    <span
      aria-hidden
      className="text-foreground/75 nx-desk:h-6 nx-desk:w-6 nx-desk:bg-transparent nx-desk:text-[color:var(--nx-t2)] flex h-[30px] w-[30px] flex-none items-center justify-center rounded-[9px] bg-[var(--sheet-fill)]"
    >
      <Icon className="h-4 w-4" />
    </span>
  );
}

/**
 * One of Find's extra rows: its title (the query's words marked), then a
 * short plain line; a row from another machine carries that machine's name
 */
export function FindRowView({
  row,
  query,
  selected,
}: {
  row: FindRow;
  query: string;
  selected?: boolean;
}) {
  const title = findRowTitle(row);
  const ranges =
    row.kind === "elsewhere" ? row.nameRanges : termRanges(title, query);
  const meta = findRowMeta(row);
  const away =
    row.kind === "elsewhere" ||
    (row.kind === "run" && rowMachine(row) !== "hub");
  return (
    <>
      <Lead row={row} />
      <Highlight
        text={title}
        ranges={ranges}
        className="min-w-0 flex-1 truncate"
      />
      <span
        data-find-meta=""
        className="text-muted-foreground flex max-w-[50%] min-w-0 flex-none items-center gap-1.5 text-[13px]"
      >
        {away && (
          <span
            data-find-machine={
              row.kind === "elsewhere" ? row.machine.name : row.run.machine.name
            }
            className="bg-nx-b2 text-foreground/80 flex-none rounded px-1.5 text-[11px] leading-[18px]"
          >
            {row.kind === "elsewhere" ? row.machine.name : row.run.machine.name}
          </span>
        )}
        <span className="truncate">
          {row.kind === "elsewhere"
            ? meta.split(" · ").slice(1).join(" · ")
            : row.kind === "run" && away
              ? [row.run.where, row.run.project?.name]
                  .filter(Boolean)
                  .join(" · ")
              : meta}
        </span>
      </span>
      {selected && (
        <kbd className="border-foreground/10 text-foreground/85 bg-foreground/[0.08] nx:font-sans nx-desk:h-5 nx-desk:min-w-5 nx-desk:bg-nx-b3 nx-desk:border-transparent inline-flex h-[22px] min-w-[22px] flex-none items-center justify-center rounded-md border px-1.5 font-mono text-[11px] font-normal">
          ↵
        </kbd>
      )}
    </>
  );
}

/** "Show all N more": the rest of the group, in place */
export function MoreRow({
  more,
  className,
}: {
  more: number;
  className?: string;
}) {
  return (
    <span
      data-find="more"
      className={cn(
        "text-muted-foreground flex min-w-0 flex-1 items-center gap-2 text-[13px]",
        className
      )}
    >
      <ChevronDown aria-hidden className="h-4 w-4 flex-none" />
      {`Show all (${more} more)`}
    </span>
  );
}
