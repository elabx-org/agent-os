"use client";

import type { ComponentType, ReactNode } from "react";
import { useTodos } from "@/data/todos";
import { HERE, type Todo } from "@/lib/todos/types";
import { openPage } from "@/stores/workspacePage";

/** A to-do of this project: by id on its machine, or by name when a chat named it */
export function inProject(
  todo: Pick<Todo, "projectId" | "projectName" | "machine">,
  project: { id: string; name: string },
  target: string
): boolean {
  if ((todo.machine ?? HERE) !== target) return false;
  if (todo.projectId) return todo.projectId === project.id;
  return (
    !!todo.projectName &&
    todo.projectName.toLowerCase() === project.name.toLowerCase()
  );
}

/**
 * The project page's Overview: how many of its to-dos are open, and Open
 * for the To-dos page. Only while Labs' To-dos is on (the caller checks)
 */
export function ProjectTodosCard({
  project,
  target,
  Card,
  CardButton,
}: {
  project: { id: string; name: string };
  /** The tab's machine; null on this server */
  target: string | null;
  Card: ComponentType<{
    title: string;
    action?: ReactNode;
    children: ReactNode;
  }>;
  CardButton: ComponentType<{ onClick: () => void; children: ReactNode }>;
}) {
  const { data, isPending, isError } = useTodos();
  const mine = (data ?? []).filter((t) =>
    inProject(t, project, target ?? HERE)
  );
  const open = mine.filter((t) => t.state !== "done").length;
  const waiting = mine.filter((t) => t.state === "todo").length;
  return (
    <Card
      title="To-dos"
      action={
        <CardButton onClick={() => openPage({ kind: "todos" })}>
          Open
        </CardButton>
      }
    >
      <p
        data-project-todos={open}
        className="text-nx-t2 px-1.5 text-[length:var(--nx-fs-sm)]"
      >
        {isPending
          ? "Reading to-dos…"
          : isError
            ? "To-dos couldn't be read."
            : open === 0
              ? `No open to-dos for ${project.name}.`
              : `${open} open${waiting ? `, ${waiting} not started` : ""}.`}
      </p>
    </Card>
  );
}
