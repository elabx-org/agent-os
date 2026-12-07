"use client";

import { useState, type ReactNode } from "react";
import {
  Check,
  ChevronLeft,
  GitPullRequest,
  MessageSquare,
  Pencil,
  Play,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { PILL } from "@/components/Runs/PipelineConfirm";
import { useTodoTimeline } from "@/data/todos";
import { addedLine, editedLine, type TodoLook } from "@/lib/todos/rules";
import { COLUMN_LABEL, PRIORITY_LABEL, type Todo } from "@/lib/todos/types";
import { dueWords, eventWords } from "@/lib/todos/view";
import { cn } from "@/lib/utils";
import { TodoFacts, TodoMark, type TodoActions } from "./TodoCard";
import { TodoForm } from "./TodoForm";
import type { TodoWorld } from "./useTodoWorld";

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * One to-do: its words (plain text), where it runs, who added and changed
 * it, and once started the chat it follows, with Open chat, Open pull
 * request, Mark done and, before it starts, Start a chat
 */
export function TodoDetail({
  todo,
  look,
  world,
  actions,
  touch,
  onBack,
  pad,
  today,
  question,
}: {
  todo: Todo;
  look: TodoLook;
  today: string;
  /** The chat's question, answerable here */
  question?: ReactNode;
  world: TodoWorld;
  actions: TodoActions & { openPull?: (() => void) | null };
  touch: boolean;
  /** Its own Back (a phone, the closed Duo); absent beside the list */
  onBack?: () => void;
  pad: string;
}) {
  const [editing, setEditing] = useState(false);
  const events = useTodoTimeline(todo.id, todo.updatedAt);
  const pull = world.pullOf(todo);
  const edited = editedLine(todo);
  const text = touch ? "text-[15px]" : "text-[length:var(--nx-fs)]";
  const small = touch ? "text-[13px]" : "text-[length:var(--nx-fs-sm)]";
  const btn = cn(PILL, "pill-secondary inline-flex items-center gap-1.5");
  const rows: [string, string][] = [
    ["Project", todo.projectName ?? "No project"],
    ["Priority", PRIORITY_LABEL[todo.priority]],
    ["Due", todo.due ? dueWords(todo.due, today) : "No due date"],
    [
      todo.chat ? "Started on" : "Runs on",
      world.machineName(todo.chat?.target ?? todo.machine) ?? "Any machine",
    ],
    [
      "Added",
      `${addedLine(todo).replace(/^Added by /, "By ")}, ${when(todo.createdAt)}`,
    ],
  ];
  if (todo.chat)
    rows.push([
      "Chat",
      `${todo.chat.name ?? "Its chat"}, ${when(todo.chat.startedAt)}`,
    ]);
  if (pull) rows.push(["Pull request", `#${pull.number}`]);
  if (todo.doneAt) rows.push(["Done", when(todo.doneAt)]);

  return (
    <div
      data-todo-detail={todo.id}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain pb-[calc(1.5rem+env(safe-area-inset-bottom))]",
        pad
      )}
    >
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="text-primary active:bg-accent -mb-2 -ml-2 flex h-11 w-max items-center gap-0.5 rounded-full pr-3 pl-1 text-[15px] font-medium"
        >
          <ChevronLeft aria-hidden className="h-5 w-5" />
          To-dos
        </button>
      )}
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <TodoMark column={look.column} />
          <span className={cn("text-nx-t2 font-medium", small)}>
            {COLUMN_LABEL[look.column]}
          </span>
          {todo.state !== "todo" && (
            <span className={cn("text-nx-t3 min-w-0 truncate", small)}>
              · {look.line}
            </span>
          )}
        </div>
        <TodoFacts todo={todo} today={today} className={small} />
        {!editing && (
          <h2
            className={cn(
              "font-semibold [overflow-wrap:anywhere]",
              touch ? "text-[20px] leading-tight" : "text-[17px]"
            )}
          >
            {todo.title}
          </h2>
        )}
        {(todo.createdBy.kind === "chat" || edited) && (
          <p className={cn("text-nx-warn", small)}>
            {[todo.createdBy.kind === "chat" ? addedLine(todo) : null, edited]
              .filter(Boolean)
              .join(" · ")}
            . Read it before you start it.
          </p>
        )}
      </div>

      {question}

      {editing ? (
        <TodoForm
          world={world}
          todo={todo}
          touch={touch}
          onDone={() => setEditing(false)}
          onCancel={() => setEditing(false)}
          autoFocus
        />
      ) : (
        <div
          data-todo-notes
          className={cn(
            "bg-nx-b2 rounded-[10px] px-3 py-2.5 [overflow-wrap:anywhere] whitespace-pre-wrap",
            text,
            !todo.notes && "text-nx-t3"
          )}
        >
          {todo.notes || "No notes."}
        </div>
      )}

      {!editing && (
        <div className="flex flex-wrap gap-2">
          {actions.start && (
            <button
              type="button"
              onClick={actions.start}
              className={cn(
                PILL,
                "pill-primary inline-flex items-center gap-1.5"
              )}
            >
              <Play aria-hidden className="h-4 w-4" />
              Start a chat
            </button>
          )}
          {pull && actions.openPull && (
            <button
              type="button"
              onClick={actions.openPull}
              className={cn(
                PILL,
                look.column === "review" ? "pill-primary" : "pill-secondary",
                "inline-flex items-center gap-1.5"
              )}
            >
              <GitPullRequest aria-hidden className="h-4 w-4" />
              Open pull request
            </button>
          )}
          {actions.openChat && (
            <button type="button" onClick={actions.openChat} className={btn}>
              <MessageSquare aria-hidden className="h-4 w-4" />
              Open chat
            </button>
          )}
          {actions.done && (
            <button type="button" onClick={actions.done} className={btn}>
              <Check aria-hidden className="h-4 w-4" />
              Mark done
            </button>
          )}
          {actions.reopen && (
            <button type="button" onClick={actions.reopen} className={btn}>
              <RotateCcw aria-hidden className="h-4 w-4" />
              Reopen
            </button>
          )}
          <button
            type="button"
            onClick={() => setEditing(true)}
            className={btn}
          >
            <Pencil aria-hidden className="h-4 w-4" />
            Edit
          </button>
          {actions.remove && (
            <button
              type="button"
              onClick={actions.remove}
              className={cn(btn, "text-nx-bad")}
            >
              <Trash2 aria-hidden className="h-4 w-4" />
              Delete
            </button>
          )}
        </div>
      )}

      <dl
        className={cn(
          "bg-nx-b2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-[10px] px-3 py-2.5",
          small
        )}
      >
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-nx-t3">{k}</dt>
            <dd className="min-w-0 truncate">{v}</dd>
          </div>
        ))}
      </dl>
      <section
        aria-label="Timeline"
        data-todo-timeline
        className="flex min-w-0 flex-col gap-1.5"
      >
        <h3 className={cn("text-nx-t3 px-1 font-medium", small)}>Timeline</h3>
        {events.isPending ? (
          <p className={cn("text-nx-t3 px-1", small)}>Reading…</p>
        ) : events.error ? (
          <p className={cn("text-nx-bad px-1", small)}>
            {(events.error as Error).message}
          </p>
        ) : (
          <ol className="bg-nx-b2 flex min-w-0 flex-col gap-1.5 rounded-[10px] px-3 py-2.5">
            {(events.data ?? []).map((e, i) => (
              <li
                key={`${e.kind}-${e.at}-${i}`}
                data-todo-event={e.kind}
                className={cn("flex min-w-0 items-baseline gap-3", small)}
              >
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {eventWords(e)}
                </span>
                <time
                  dateTime={new Date(e.at).toISOString()}
                  className="text-nx-t3 flex-none tabular-nums"
                >
                  {when(e.at)}
                </time>
              </li>
            ))}
          </ol>
        )}
        {(events.data ?? []).some((e) => e.derived) && (
          <p className={cn("text-nx-t3 px-1", small)}>
            Older steps are read off the to-do, so some may be missing.
          </p>
        )}
      </section>
      <p className={cn("text-nx-t3 flex items-center gap-1.5", small)}>
        <ShieldCheck aria-hidden className="h-3.5 w-3.5 flex-none" />
        Chats can add and update to-dos. Only you start or delete them.
      </p>
    </div>
  );
}
