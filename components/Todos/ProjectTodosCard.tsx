"use client";

import { useState, type ComponentType, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { useTodos, useTodoWrite } from "@/data/todos";
import { HERE, TITLE_MAX, type Todo } from "@/lib/todos/types";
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
  const write = useTodoWrite();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  // A to-do for this project, added without leaving its page
  const add = async () => {
    const words = title.trim();
    if (!words || busy) return;
    setBusy(true);
    setLine(null);
    const result = await write("/api/todos", "POST", {
      title: words,
      notes: "",
      machine: target,
      projectId: project.id,
      projectName: project.name,
    });
    setBusy(false);
    if (!result.ok) return setLine(result.line);
    setTitle("");
  };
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
      <form
        data-project-todo-add
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
        className="mt-2 flex min-w-0 items-center gap-2 px-1.5"
      >
        <input
          aria-label={`New to-do for ${project.name}`}
          placeholder="Add a to-do for this project"
          value={title}
          maxLength={TITLE_MAX}
          onChange={(e) => setTitle(e.target.value)}
          className="bg-nx-b0 border-nx-ln nx-desk:h-[32px] nx-desk:text-[length:var(--nx-fs)] h-[44px] min-w-0 flex-1 rounded-[10px] border px-2.5 text-[16px]"
        />
        <button
          type="submit"
          disabled={!title.trim() || busy}
          aria-label="Add"
          className="pill pill-primary nx-desk:h-[32px] nx-desk:w-[32px] grid h-[44px] w-[44px] flex-none place-items-center disabled:opacity-50"
        >
          <Plus aria-hidden className="h-4 w-4" />
        </button>
      </form>
      {line && (
        <p
          role="status"
          className="text-nx-bad mt-1 px-1.5 text-[length:var(--nx-fs-sm)]"
        >
          {line}
        </p>
      )}
    </Card>
  );
}
