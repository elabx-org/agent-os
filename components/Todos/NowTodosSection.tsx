"use client";

import { useMemo } from "react";
import { GroupCard, GroupRow } from "@/components/a/GroupCard";
import { SectionTitle } from "@/components/a/SectionTitle";
import type { SessionStatus } from "@/components/views/types";
import { useTodos } from "@/data/todos";
import { runNav } from "@/lib/nav-actions";
import type { Session } from "@/lib/db";
import type { ProjectWithDevServers } from "@/lib/projects";
import { nowTodoLine, nowTodos, todoRef } from "@/lib/todos/view";
import { cn } from "@/lib/utils";
import { openPage } from "@/stores/workspacePage";
import { TodoMark } from "./TodoCard";
import { useToday } from "./useToday";
import { useTodoWorld } from "./useTodoWorld";

/** Rows Now shows; the rest are on the To-dos page */
const SHOWN = 6;
const NO_PROJECTS: ProjectWithDevServers[] = [];

/**
 * Now's To-dos (Labs' To-dos only; the caller checks the flag): the ones
 * waiting for the owner, then the overdue ones, then those in progress,
 * as Now's rows. A row opens the to-do
 */
export function NowTodosSection({
  sessions,
  sessionStatuses,
  onOpenSession,
  wide,
}: {
  sessions: Session[];
  sessionStatuses: Record<string, SessionStatus>;
  onOpenSession: (session: Session) => void;
  wide: boolean;
}) {
  const { data } = useTodos();
  const today = useToday();
  const world = useTodoWorld(
    { sessions, sessionStatuses, projects: NO_PROJECTS },
    onOpenSession
  );
  const rows = useMemo(
    () =>
      nowTodos(
        (data ?? []).map((todo) => ({ todo, look: world.look(todo) })),
        today
      ),
    [data, world, today]
  );
  if (!rows.length) return null;
  return (
    <section
      data-now-todos
      className={cn("flex flex-col", wide ? "gap-3.5" : "gap-2")}
    >
      <SectionTitle
        action={{ label: "All to-dos", onClick: () => runNav("todos") }}
      >
        To-dos · {rows.length}
      </SectionTitle>
      <GroupCard aria-label="To-dos">
        {rows.slice(0, SHOWN).map((row) => (
          <GroupRow
            key={row.item.todo.id}
            leading={<TodoMark column={row.item.look.column} />}
            title={row.item.todo.title}
            subtitle={
              <span
                data-now-todo-reason={row.reason}
                className={cn(
                  row.reason === "overdue" && "text-nx-bad",
                  row.reason === "needs" && "text-nx-warn"
                )}
              >
                {nowTodoLine(row, today)}
              </span>
            }
            trailing={todoRef(row.item.todo) || undefined}
            chevron={!wide}
            onClick={() =>
              openPage({ kind: "todos", todoId: row.item.todo.id })
            }
          />
        ))}
      </GroupCard>
    </section>
  );
}
