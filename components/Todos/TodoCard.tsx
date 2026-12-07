"use client";

import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleAlert,
  Ellipsis,
  Eye,
  Loader,
  MessageSquare,
  Play,
  RotateCcw,
  Trash2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ReactNode } from "react";
import { addedLine, editedLine, type TodoLook } from "@/lib/todos/rules";
import type { Todo, TodoColumn, TodoPriority } from "@/lib/todos/types";
import {
  dueTone,
  dueWords,
  priorityWord,
  todoRef,
  type DueTone,
} from "@/lib/todos/view";
import { cn } from "@/lib/utils";

/** The state's small round mark, as the plan draws it */
export function TodoMark({
  column,
  className,
}: {
  column: TodoColumn;
  className?: string;
}) {
  const base = cn(
    "grid h-[18px] w-[18px] flex-none place-items-center rounded-full",
    className
  );
  if (column === "todo")
    return (
      <span
        aria-hidden
        className={cn(base, "border-nx-t3 border-[1.5px] border-dashed")}
      />
    );
  if (column === "working")
    return (
      <span aria-hidden className={cn(base, "bg-nx-run-bg text-nx-run")}>
        <Loader className="h-3 w-3" />
      </span>
    );
  if (column === "needs")
    return (
      <span aria-hidden className={cn(base, "bg-nx-warn-bg text-nx-warn")}>
        <CircleAlert className="h-3 w-3" />
      </span>
    );
  if (column === "review")
    return (
      <span aria-hidden className={cn(base, "bg-nx-acbg text-nx-ac2")}>
        <Eye className="h-3 w-3" />
      </span>
    );
  return (
    <span aria-hidden className={cn(base, "bg-nx-ok-bg text-nx-ok")}>
      <Check className="h-3 w-3" />
    </span>
  );
}

const TONE_TEXT: Record<TodoLook["tone"], string> = {
  quiet: "text-nx-t3",
  work: "text-nx-t2",
  warn: "text-nx-warn",
  bad: "text-nx-bad",
  ok: "text-nx-ok",
  accent: "text-nx-ac2",
};

const PRIORITY_TEXT: Record<TodoPriority, string> = {
  urgent: "text-nx-bad",
  high: "text-nx-warn",
  medium: "text-nx-t2",
  low: "text-nx-t3",
  none: "text-nx-t3",
};
const DUE_TEXT: Record<DueTone, string> = {
  bad: "text-nx-bad",
  warn: "text-nx-warn",
  quiet: "text-nx-t3",
};

/** "#12 · High · Due yesterday": the number, the priority and the due day */
export function TodoFacts({
  todo,
  today,
  className,
}: {
  todo: Todo;
  today: string;
  className?: string;
}) {
  const priority = priorityWord(todo.priority);
  return (
    <span
      data-todo-facts
      className={cn("flex min-w-0 flex-wrap items-center gap-x-2", className)}
    >
      {todo.number > 0 && (
        <span
          data-todo-number={todo.number}
          className="text-nx-t3 tabular-nums"
        >
          {todoRef(todo)}
        </span>
      )}
      {priority && (
        <span
          data-todo-priority={todo.priority}
          className={cn("font-medium", PRIORITY_TEXT[todo.priority])}
        >
          {priority}
        </span>
      )}
      {todo.due && (
        <span
          data-todo-due={todo.due}
          className={cn(DUE_TEXT[dueTone(todo, today)])}
        >
          {dueWords(todo.due, today)}
        </span>
      )}
    </span>
  );
}

/** What a card's menu can do; absent: not offered here */
export interface TodoActions {
  open: () => void;
  start?: () => void;
  openChat?: (() => void) | null;
  up?: () => void;
  down?: () => void;
  done?: () => void;
  reopen?: () => void;
  remove?: () => void;
}

/** The card's ⋯: every action, so touch never needs a drag */
export function TodoMenu({
  todo,
  actions,
  touch,
}: {
  todo: Todo;
  actions: TodoActions;
  touch: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`More for ${todo.title}`}
        className={cn(
          "text-nx-t3 hover:bg-nx-b3 hover:text-foreground grid flex-none place-items-center rounded-full",
          touch ? "h-[44px] w-[44px]" : "h-[26px] w-[26px]"
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <Ellipsis aria-hidden className="h-4 w-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.start && (
          <DropdownMenuItem onSelect={actions.start}>
            <Play aria-hidden className="h-4 w-4" />
            Start a chat…
          </DropdownMenuItem>
        )}
        {actions.openChat && (
          <DropdownMenuItem onSelect={actions.openChat}>
            <MessageSquare aria-hidden className="h-4 w-4" />
            Open chat
          </DropdownMenuItem>
        )}
        {actions.up && (
          <DropdownMenuItem onSelect={actions.up}>
            <ArrowUp aria-hidden className="h-4 w-4" />
            Move up
          </DropdownMenuItem>
        )}
        {actions.down && (
          <DropdownMenuItem onSelect={actions.down}>
            <ArrowDown aria-hidden className="h-4 w-4" />
            Move down
          </DropdownMenuItem>
        )}
        {actions.done && (
          <DropdownMenuItem onSelect={actions.done}>
            <Check aria-hidden className="h-4 w-4" />
            Mark done
          </DropdownMenuItem>
        )}
        {actions.reopen && (
          <DropdownMenuItem onSelect={actions.reopen}>
            <RotateCcw aria-hidden className="h-4 w-4" />
            Reopen
          </DropdownMenuItem>
        )}
        {actions.remove && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={actions.remove}>
              <Trash2 aria-hidden className="h-4 w-4" />
              Delete
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** "feather-builder · Mac Studio", from what the to-do names */
export function whereLine(
  todo: Todo,
  machineName: (id: string | null) => string | null
): string {
  const machine = machineName(todo.chat?.target ?? todo.machine);
  return [todo.projectName ?? "No project", machine]
    .filter(Boolean)
    .join(" · ");
}

/**
 * One to-do: its title, project and machine, who added or last changed it,
 * and once started the chat's state line with Open chat. Every word from a
 * to-do is drawn as plain text
 */
export function TodoCard({
  todo,
  look,
  where,
  actions,
  touch,
  board,
  selected,
  drag,
  today,
  question,
}: {
  todo: Todo;
  look: TodoLook;
  where: string;
  /** The owner's calendar day, for the due words */
  today: string;
  /** The chat's question, answerable here */
  question?: ReactNode;
  actions: TodoActions;
  touch: boolean;
  /** A board card (a box) rather than a list row */
  board: boolean;
  selected?: boolean;
  /** The desktop: drag to reorder To do, or onto In progress or a project to start */
  drag?: {
    onDragStart: (e: React.DragEvent) => void;
    onDragOver: (e: React.DragEvent) => void;
    onDrop: (e: React.DragEvent) => void;
    onDragEnd: () => void;
    over: boolean;
  };
}) {
  const byChat = todo.createdBy.kind === "chat";
  const edited = editedLine(todo);
  const who = byChat ? addedLine(todo) : null;
  const showLine = todo.state !== "todo";
  return (
    <div
      data-todo={todo.id}
      data-todo-column={look.column}
      draggable={!!drag}
      onDragStart={drag?.onDragStart}
      onDragOver={drag?.onDragOver}
      onDrop={drag?.onDrop}
      onDragEnd={drag?.onDragEnd}
      className={cn(
        "group/todo relative flex min-w-0 flex-col gap-1.5",
        board
          ? "bg-nx-b0 border-nx-ln rounded-[10px] border p-2"
          : "rounded-[10px] px-1.5",
        selected && "ring-primary ring-2",
        drag?.over && "border-t-primary border-t-2",
        drag && "cursor-grab"
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <button
          type="button"
          onClick={actions.open}
          className={cn(
            "flex min-w-0 flex-1 items-start gap-2.5 text-left outline-offset-2",
            touch ? "min-h-[44px] py-1.5" : "min-h-[36px] py-1"
          )}
        >
          <TodoMark column={look.column} className="mt-[2px]" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              className={cn(
                "line-clamp-2 font-medium [overflow-wrap:anywhere]",
                touch ? "text-[15px]" : "text-[length:var(--nx-fs)]",
                todo.state === "done" && "text-nx-t2"
              )}
            >
              {todo.title}
            </span>
            <span
              className={cn(
                "text-nx-t3 flex min-w-0 flex-wrap items-center gap-x-2",
                touch ? "text-[13px]" : "text-[length:var(--nx-fs-sm)]"
              )}
            >
              <TodoFacts todo={todo} today={today} className="flex-none" />
              <span className="min-w-0 flex-1 truncate">{where}</span>
            </span>
            {(who || edited) && (
              <span
                className={cn(
                  "text-nx-warn truncate",
                  touch ? "text-[13px]" : "text-[length:var(--nx-fs-sm)]"
                )}
              >
                {[who, edited].filter(Boolean).join(" · ")}
              </span>
            )}
            {showLine && (
              <span
                className={cn(
                  "truncate",
                  TONE_TEXT[look.tone],
                  touch ? "text-[13px]" : "text-[length:var(--nx-fs-sm)]"
                )}
              >
                {look.line}
              </span>
            )}
          </span>
        </button>
        <div className="flex flex-none items-center">
          {actions.openChat && (
            <button
              type="button"
              onClick={actions.openChat}
              aria-label={`Open the chat for ${todo.title}`}
              title="Open chat"
              className={cn(
                "text-nx-t3 hover:bg-nx-b3 hover:text-foreground grid place-items-center rounded-full",
                touch ? "h-[44px] w-[44px]" : "h-[26px] w-[26px]"
              )}
            >
              <MessageSquare aria-hidden className="h-4 w-4" />
            </button>
          )}
          <TodoMenu todo={todo} actions={actions} touch={touch} />
        </div>
      </div>
      {question && <div className="min-w-0 pl-[26px]">{question}</div>}
    </div>
  );
}
