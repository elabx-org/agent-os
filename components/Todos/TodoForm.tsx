"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, Plus } from "lucide-react";
import { PILL } from "@/components/Runs/PipelineConfirm";
import { useTodoWrite } from "@/data/todos";
import {
  HERE,
  NOTES_MAX,
  PRIORITY_LABEL,
  TITLE_MAX,
  TODO_PRIORITIES,
  type Todo,
  type TodoPriority,
} from "@/lib/todos/types";
import { cn } from "@/lib/utils";
import type { TodoWorld } from "./useTodoWorld";

const ANY = "";

/** What the form holds */
interface Draft {
  title: string;
  notes: string;
  machine: string;
  projectId: string;
  priority: TodoPriority;
  /** "YYYY-MM-DD" or "" */
  due: string;
}

const fieldClass = (touch: boolean) =>
  cn(
    "bg-nx-b0 border-nx-ln min-w-0 rounded-[10px] border px-2.5",
    touch ? "h-[44px] text-[16px]" : "h-[32px] text-[length:var(--nx-fs)]"
  );

/**
 * A to-do's words and where it goes: the title first, then (Details) its
 * notes, a machine and a project on that machine. Adds a new one, or saves
 * changes to `todo`
 */
export function TodoForm({
  world,
  todo,
  projectId: fixedProject,
  defaultProject,
  touch,
  onDone,
  onCancel,
  autoFocus,
}: {
  world: TodoWorld;
  /** Editing this one; absent: a new to-do */
  todo?: Todo;
  /** A new to-do in this project on this server (the project page) */
  projectId?: string;
  /** A new to-do starts in this project, by name (the page's project filter) */
  defaultProject?: string;
  touch: boolean;
  onDone?: (todo: Todo | null) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
}) {
  const write = useTodoWrite();
  const [draft, setDraft] = useState<Draft>(() => ({
    title: todo?.title ?? "",
    notes: todo?.notes ?? "",
    machine: todo?.machine ?? ANY,
    projectId:
      todo?.projectId ??
      fixedProject ??
      (defaultProject
        ? (world
            .projectsOn(HERE)
            ?.find((p) => p.name.toLowerCase() === defaultProject.toLowerCase())
            ?.id ?? "")
        : ""),
    priority: todo?.priority ?? "none",
    due: todo?.due ?? "",
  }));
  const [open, setOpen] = useState(!!todo);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const projectTarget = draft.machine || HERE;
  const projects = world.projectsOn(projectTarget);
  const started = !!todo && todo.state !== "todo";

  const submit = async () => {
    const title = draft.title.trim();
    if (!title || busy) return;
    setBusy(true);
    setLine(null);
    const project = projects?.find((p) => p.id === draft.projectId) ?? null;
    const where = {
      machine: draft.machine || null,
      projectId: project?.id ?? null,
      projectName: project?.name ?? null,
    };
    const due = draft.due || null;
    const body = todo
      ? {
          ...(title !== todo.title && { title }),
          ...(draft.notes !== todo.notes && { notes: draft.notes }),
          ...(draft.priority !== todo.priority && {
            priority: draft.priority,
          }),
          ...(due !== todo.due && { due }),
          ...(where.machine !== todo.machine && { machine: where.machine }),
          ...(where.projectId !== todo.projectId && {
            projectId: where.projectId,
            projectName: where.projectName,
          }),
        }
      : {
          title,
          notes: draft.notes,
          ...where,
          ...(draft.priority !== "none" && { priority: draft.priority }),
          ...(due && { due }),
        };
    if (todo && !Object.keys(body).length) {
      setBusy(false);
      onDone?.(todo);
      return;
    }
    const result = await write(
      todo ? `/api/todos/${todo.id}` : "/api/todos",
      todo ? "PATCH" : "POST",
      body
    );
    setBusy(false);
    if (!result.ok) {
      setLine(result.line);
      return;
    }
    if (!todo) {
      setDraft((d) => ({ ...d, title: "", notes: "" }));
    }
    onDone?.(result.todo);
  };

  const size = touch ? "text-[13px]" : "text-[length:var(--nx-fs-sm)]";
  const projectSelect = (
    <select
      data-todo-field="project"
      aria-label="Project"
      value={draft.projectId}
      disabled={!!fixedProject && !todo}
      onChange={(e) => set({ projectId: e.target.value })}
      className={cn(fieldClass(touch), "w-full")}
    >
      <option value="">
        {todo ? "No project" : "No project (shows everywhere)"}
      </option>
      {(projects ?? []).map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
      {/* Kept by name when its machine can't be read now */}
      {draft.projectId && !projects?.some((p) => p.id === draft.projectId) && (
        <option value={draft.projectId}>
          {todo?.projectName ?? "This project"}
        </option>
      )}
    </select>
  );
  return (
    <form
      data-todo-form={todo ? "edit" : "add"}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex min-w-0 items-center gap-2">
        <input
          autoFocus={autoFocus}
          aria-label={todo ? "Title" : "New to-do"}
          placeholder={todo ? "Title" : "Add a to-do"}
          value={draft.title}
          maxLength={TITLE_MAX}
          onChange={(e) => set({ title: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Escape") onCancel?.();
          }}
          className={cn(fieldClass(touch), "flex-1")}
        />
        {!todo && (
          <button
            type="submit"
            disabled={!draft.title.trim() || busy}
            aria-label="Add"
            className={cn(
              "pill pill-primary grid flex-none place-items-center disabled:opacity-50",
              touch ? "h-[44px] w-[44px]" : "h-[32px] w-[32px]"
            )}
          >
            <Plus aria-hidden className="h-4 w-4" />
          </button>
        )}
      </div>
      {/* A new to-do's project is in plain sight, not behind the details */}
      {!todo && !fixedProject && projectSelect}
      {!todo && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className={cn(
            "text-nx-t3 hover:text-foreground flex max-w-full min-w-0 items-center gap-1 text-left",
            touch ? "min-h-[44px] text-[14px]" : "min-h-[24px]",
            size
          )}
        >
          {open ? (
            <ChevronUp aria-hidden className="h-3.5 w-3.5 flex-none" />
          ) : (
            <ChevronDown aria-hidden className="h-3.5 w-3.5 flex-none" />
          )}
          <span className="min-w-0">Notes, priority, due date, machine</span>
        </button>
      )}
      {open && (
        <>
          <textarea
            aria-label="Notes"
            placeholder="Notes (optional): what the chat will need to know"
            value={draft.notes}
            maxLength={NOTES_MAX}
            rows={touch ? 4 : 3}
            onChange={(e) => set({ notes: e.target.value })}
            className={cn(
              "bg-nx-b0 border-nx-ln min-w-0 resize-y rounded-[10px] border px-2.5 py-2",
              touch ? "text-[16px]" : "text-[length:var(--nx-fs)]"
            )}
          />
          <div className="grid min-w-0 grid-cols-1 gap-2 min-[420px]:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1">
              <span className={cn("text-nx-t3", size)}>Priority</span>
              <select
                data-todo-field="priority"
                value={draft.priority}
                onChange={(e) =>
                  set({ priority: e.target.value as TodoPriority })
                }
                className={fieldClass(touch)}
              >
                {TODO_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_LABEL[p]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-0 flex-col gap-1">
              <span className={cn("text-nx-t3", size)}>Due date</span>
              <span className="flex min-w-0 items-center gap-1">
                <input
                  type="date"
                  data-todo-field="due"
                  value={draft.due}
                  onChange={(e) => set({ due: e.target.value })}
                  className={cn(fieldClass(touch), "min-w-0 flex-1")}
                />
                {draft.due && (
                  <button
                    type="button"
                    onClick={() => set({ due: "" })}
                    className={cn(
                      "text-nx-t3 hover:text-foreground flex-none px-1.5",
                      touch ? "min-h-[44px] text-[14px]" : size
                    )}
                  >
                    Clear
                  </button>
                )}
              </span>
            </label>
          </div>
          {!started && (
            <div className="grid min-w-0 grid-cols-1 gap-2 min-[420px]:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-1">
                <span className={cn("text-nx-t3", size)}>Machine</span>
                <select
                  value={draft.machine}
                  onChange={(e) =>
                    set({ machine: e.target.value, projectId: "" })
                  }
                  className={fieldClass(touch)}
                >
                  <option value={ANY}>Any machine</option>
                  {world.machines.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              {todo && (
                <label className="flex min-w-0 flex-col gap-1">
                  <span className={cn("text-nx-t3", size)}>Project</span>
                  {projectSelect}
                </label>
              )}
            </div>
          )}
        </>
      )}
      {line && (
        <p role="status" className={cn("text-nx-bad", size)}>
          {line}
        </p>
      )}
      {todo && (
        <div className="flex flex-col-reverse gap-2 min-[440px]:flex-row min-[440px]:justify-end">
          <button
            type="button"
            onClick={onCancel}
            className={cn(PILL, "pill-secondary")}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!draft.title.trim() || busy}
            className={cn(PILL, "pill-primary px-5")}
          >
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      )}
    </form>
  );
}
