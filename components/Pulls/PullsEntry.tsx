"use client";

import { GitPullRequest } from "lucide-react";
import { usePullCount } from "@/data/pulls";
import { runNav } from "@/lib/nav-actions";
import { countLabel } from "@/lib/pulls/words";
import { cn } from "@/lib/utils";

/**
 * The phone's way to Pull requests from Now, beside Runs, with how many
 * need you (from the server's last count; nothing is drawn for none)
 */
export function PullsEntry({ after }: { after: boolean }) {
  const count = usePullCount()?.needYou ?? 0;
  return (
    <button
      type="button"
      onClick={() => runNav("pulls")}
      aria-label={count > 0 ? `Pull requests, ${countLabel(count)}` : undefined}
      className={cn(
        "text-muted-foreground active:bg-accent -mr-2 flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-[15px] font-medium",
        after ? "ml-2" : "ml-auto"
      )}
    >
      <GitPullRequest aria-hidden className="h-[18px] w-[18px]" />
      Pull requests
      {count > 0 && (
        <span className="bg-nx-warn-bg text-nx-warn rounded-full px-1.5 text-[13px] leading-5 tabular-nums">
          {count}
        </span>
      )}
    </button>
  );
}

/** The old look's sidebar number beside Pull requests: nothing for none */
export function PullsCount() {
  const count = usePullCount()?.needYou ?? 0;
  if (count <= 0) return null;
  return (
    <span
      aria-label={countLabel(count)}
      className="text-muted-foreground flex-none text-[13px] tabular-nums"
    >
      {count}
    </span>
  );
}
