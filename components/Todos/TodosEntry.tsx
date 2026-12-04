"use client";

import { ListTodo } from "lucide-react";
import { useTodoCount } from "@/data/todos";
import { runNav } from "@/lib/nav-actions";
import { cn } from "@/lib/utils";

/**
 * The phone's way to To-dos from Now, with how many aren't done. Beside
 * the other ways there it is its icon alone, so the row still fits
 */
export function TodosEntry({
  after,
  iconOnly,
}: {
  after: boolean;
  iconOnly: boolean;
}) {
  const count = useTodoCount();
  const label = count > 0 ? `To-dos, ${count} open` : "To-dos";
  return (
    <button
      type="button"
      onClick={() => runNav("todos")}
      aria-label={iconOnly || count > 0 ? label : undefined}
      className={cn(
        "text-muted-foreground active:bg-accent -mr-2 flex h-11 shrink-0 items-center gap-1.5 rounded-full text-[15px] font-medium",
        iconOnly ? "min-w-11 justify-center px-2" : "px-3",
        after ? "ml-2" : "ml-auto"
      )}
    >
      <ListTodo aria-hidden className="h-[18px] w-[18px]" />
      {!iconOnly && "To-dos"}
      {count > 0 && (
        <span className="bg-nx-b3 text-foreground rounded-full px-1.5 text-[13px] leading-5 tabular-nums">
          {count}
        </span>
      )}
    </button>
  );
}
