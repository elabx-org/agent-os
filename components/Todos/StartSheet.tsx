"use client";

import { useEffect, useMemo, useState } from "react";
import { Laptop, Server } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useFoldStyle, PILL } from "@/components/Runs/PipelineConfirm";
import { useTodos, useTodoWrite } from "@/data/todos";
import { useViewport } from "@/hooks/useViewport";
import { fetchOn } from "@/lib/client/machine";
import { firstMessage } from "@/lib/todos/rules";
import { HERE, type Todo } from "@/lib/todos/types";
import { cn } from "@/lib/utils";
import type { ProjectChoice, TodoWorld } from "./useTodoWorld";

const NO_PROJECT = "";

/** The project to offer first on a machine: the to-do's own, else by name */
function projectFor(
  todo: Todo,
  target: string,
  list: ProjectChoice[] | null
): string {
  if (!list) return NO_PROJECT;
  const own = todo.machine ?? HERE;
  if (todo.projectId && own === target) {
    const hit = list.find((p) => p.id === todo.projectId);
    if (hit) return hit.id;
  }
  if (todo.projectName) {
    const key = todo.projectName.toLowerCase();
    const hit = list.find((p) => p.name.toLowerCase() === key);
    if (hit) return hit.id;
  }
  return NO_PROJECT;
}

/**
 * Start a to-do: where it runs (this server, or a linked machine that allows
 * agents), in which project, and the exact first message the chat gets.
 * Nothing starts until Start chat; a to-do a chat changed since the sheet
 * opened is shown again first
 */
export function StartSheet({
  todo,
  world,
  onClose,
  onStarted,
}: {
  todo: Todo | null;
  world: TodoWorld;
  onClose: () => void;
  onStarted?: (todo: Todo) => void;
}) {
  const { isTouch } = useViewport();
  const foldStyle = useFoldStyle();
  const write = useTodoWrite();
  const { refetch } = useTodos();
  // What the owner is reading: kept as opened, until they're shown a change
  const [shown, setShown] = useState<Todo | null>(todo);
  const [target, setTarget] = useState<string>(HERE);
  const [projectId, setProjectId] = useState<string>(NO_PROJECT);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);

  useEffect(() => {
    setShown(todo);
    setLine(null);
    if (!todo) return;
    const wanted =
      todo.machine && world.machines.some((m) => m.id === todo.machine)
        ? todo.machine
        : HERE;
    setTarget(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todo?.id]);

  const projects = world.projectsOn(target);
  const projectKey = projects?.map((p) => p.id).join(",") ?? "";
  useEffect(() => {
    if (shown) setProjectId(projectFor(shown, target, projects));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown?.id, target, projectKey]);

  const project = projects?.find((p) => p.id === projectId) ?? null;
  const text = useMemo(
    () => (shown ? firstMessage(shown, project?.prompt) : ""),
    [shown, project]
  );
  const machine = world.machines.find((m) => m.id === target);

  const start = async () => {
    if (!shown || busy) return;
    setBusy(true);
    setLine(null);
    try {
      // A chat may have changed it while the sheet was open: show that first
      const fresh = (await refetch()).data?.find((t) => t.id === shown.id);
      if (!fresh) {
        setLine("This to-do was deleted.");
        return;
      }
      if (fresh.state !== "todo") {
        setLine("It has started already.");
        return;
      }
      if (fresh.updatedAt !== shown.updatedAt) {
        setShown(fresh);
        setLine("It changed since you opened it. Read it again, then start.");
        return;
      }
      let res: Response;
      try {
        res = await fetchOn(target, "/api/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: shown.title.slice(0, 60),
            workingDirectory: project?.directory ?? "~",
            projectId: project?.id ?? null,
            // The server puts the project's own first message before it,
            // as the sheet shows
            initialPrompt: firstMessage(shown),
            useWorktree: false,
            useTmux: true,
            launch: true,
          }),
        });
      } catch {
        setLine(`${machine?.name ?? "The machine"} couldn't be reached.`);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        session?: { id: string; name: string };
        error?: string;
      };
      if (!data.session) {
        setLine(data.error || "The chat couldn't be started.");
        return;
      }
      const linked = await write(`/api/todos/${shown.id}/start`, "POST", {
        target,
        sessionId: data.session.id,
        sessionName: data.session.name,
      });
      if (!linked.ok) {
        setLine(
          `The chat started, but the to-do couldn't follow it: ${linked.line}`
        );
        return;
      }
      if (linked.todo) onStarted?.(linked.todo);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const touch = isTouch;
  return (
    <Dialog open={!!todo} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={!touch}
        style={foldStyle}
        className="nx-desk:max-w-[520px] max-h-[min(88vh,860px)] gap-4 overflow-y-auto after:hidden sm:max-w-[520px]"
        data-todo-start
      >
        <DialogHeader className="text-left">
          <DialogTitle className="[overflow-wrap:anywhere]">
            Start a chat
          </DialogTitle>
          <DialogDescription className="sr-only">
            Where this to-do runs and the first message its chat gets
          </DialogDescription>
        </DialogHeader>
        {shown && (
          <div className="flex min-w-0 flex-col gap-4">
            <p className="nx-desk:text-[length:var(--nx-fs)] text-[16px] font-semibold [overflow-wrap:anywhere]">
              {shown.title}
            </p>
            <fieldset className="flex min-w-0 flex-col gap-2">
              <legend className="text-nx-t3 mb-1.5 text-[13px] font-medium">
                Run on
              </legend>
              {world.machines.map((m) => {
                const Icon = m.id === HERE ? Server : Laptop;
                const on = m.id === target;
                return (
                  <label
                    key={m.id}
                    className={cn(
                      "flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-[12px] border px-3",
                      on
                        ? "border-primary bg-nx-acbg"
                        : "border-nx-ln bg-nx-b2",
                      !m.online && "opacity-60"
                    )}
                  >
                    <input
                      type="radio"
                      name="todo-start-target"
                      value={m.id}
                      checked={on}
                      disabled={!m.online}
                      onChange={() => setTarget(m.id)}
                      className="accent-primary h-4 w-4 flex-none"
                    />
                    <Icon
                      aria-hidden
                      className="text-nx-t2 h-4 w-4 flex-none"
                    />
                    <span className="nx-desk:text-[length:var(--nx-fs)] min-w-0 flex-1 truncate text-[15px]">
                      {m.name}
                    </span>
                    {!m.online && (
                      <span className="text-nx-t3 text-[13px]">Offline</span>
                    )}
                  </label>
                );
              })}
              {world.machines.length === 1 && (
                <p className="text-nx-t3 text-[13px]">
                  Linked machines that let chats use them show here too.
                </p>
              )}
            </fieldset>
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className="text-nx-t3 text-[13px] font-medium">
                Project
              </span>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="bg-nx-b2 border-nx-ln nx-desk:h-[32px] nx-desk:text-[length:var(--nx-fs)] h-[44px] min-w-0 rounded-[10px] border px-2.5 text-[15px]"
              >
                <option value={NO_PROJECT}>No project (home folder)</option>
                {(projects ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {!projects && (
                <span className="text-nx-t3 text-[13px]">
                  Reading {machine?.name ?? "the machine"}&apos;s projects…
                </span>
              )}
            </label>
            <div className="flex min-w-0 flex-col gap-1.5">
              <span className="text-nx-t3 text-[13px] font-medium">
                First message, exactly as it is sent
              </span>
              {/* Plain text: a chat may have written it */}
              <div
                data-todo-first-message
                className="bg-nx-b1 border-nx-ln nx-desk:text-[length:var(--nx-fs-sm)] max-h-[220px] overflow-y-auto rounded-[10px] border px-3 py-2 text-[14px] [overflow-wrap:anywhere] whitespace-pre-wrap"
              >
                {text}
              </div>
              {shown.createdBy.kind === "chat" || shown.editedBy ? (
                <p className="text-nx-warn text-[13px]">
                  A chat wrote some of this. Read it before you start it.
                </p>
              ) : null}
            </div>
            {line && (
              <p
                role="status"
                className="text-nx-bad nx-desk:text-[length:var(--nx-fs)] text-[14px] [overflow-wrap:anywhere]"
              >
                {line}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 min-[440px]:flex-row min-[440px]:justify-end">
              <button
                type="button"
                onClick={onClose}
                className={cn(PILL, "pill-secondary")}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void start()}
                disabled={busy || !machine?.online}
                className={cn(PILL, "pill-primary px-5")}
              >
                {busy ? "Starting…" : "Start chat"}
              </button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
