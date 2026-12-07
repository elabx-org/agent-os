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
import { MODELS } from "@/components/BackgroundAgents";
import { useClaudeModels } from "@/data/claude-models";
import { useTodos, useTodoWrite } from "@/data/todos";
import { branchForFeature, branchFromTask } from "@/lib/branch-name";
import { claudeModelName } from "@/lib/claude-models";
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

/** Where a drop asked to start it: a project (by name) on a machine */
export interface StartWish {
  target?: string;
  projectName?: string;
}

/** A branch for the to-do's own worktree: from its title, else its number */
export function todoBranch(todo: Pick<Todo, "title" | "number">): string {
  return branchFromTask(todo.title) || `todo-${todo.number || 1}`;
}

/**
 * Start a to-do: where it runs (this server, or a linked machine that allows
 * agents), in which project, with which model, in its own worktree or not,
 * and the exact first message the chat gets. The chat is made by POST
 * /api/sessions on that machine, as the New chat form makes one, so the
 * same server checks apply. Nothing starts until Start chat; a to-do a
 * chat changed since the sheet opened is shown again first
 */
export function StartSheet({
  todo,
  world,
  onClose,
  onStarted,
  wish,
}: {
  todo: Todo | null;
  world: TodoWorld;
  onClose: () => void;
  onStarted?: (todo: Todo) => void;
  /** From a drop onto a project */
  wish?: StartWish | null;
}) {
  const { isTouch } = useViewport();
  const foldStyle = useFoldStyle();
  const write = useTodoWrite();
  const { refetch } = useTodos();
  const { models: claudeDefaults } = useClaudeModels();
  const [model, setModel] = useState("");
  const [worktree, setWorktree] = useState(false);
  const [branch, setBranch] = useState("");
  // What the owner is reading: kept as opened, until they're shown a change
  const [shown, setShown] = useState<Todo | null>(todo);
  const [target, setTarget] = useState<string>(HERE);
  const [projectId, setProjectId] = useState<string>(NO_PROJECT);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);

  useEffect(() => {
    setShown(todo);
    setLine(null);
    setModel("");
    setWorktree(false);
    if (!todo) return;
    setBranch(todoBranch(todo));
    const machine = wish?.target ?? todo.machine;
    const wanted =
      machine && world.machines.some((m) => m.id === machine) ? machine : HERE;
    setTarget(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todo?.id]);

  const projects = world.projectsOn(target);
  const projectKey = projects?.map((p) => p.id).join(",") ?? "";
  useEffect(() => {
    if (!shown) return;
    const asked = wish?.projectName?.toLowerCase();
    const hit = asked
      ? projects?.find((p) => p.name.toLowerCase() === asked)
      : null;
    setProjectId(hit ? hit.id : projectFor(shown, target, projects));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown?.id, target, projectKey]);

  const project = projects?.find((p) => p.id === projectId) ?? null;
  const text = useMemo(
    () => (shown ? firstMessage(shown, project?.prompt) : ""),
    [shown, project]
  );
  const machine = world.machines.find((m) => m.id === target);
  // Its own worktree needs a project's folder (a git repository)
  const canWorktree = !!project;
  const useWorktree = worktree && canWorktree;
  const featureName = branch.trim() || (shown ? todoBranch(shown) : "");
  const models = claudeDefaults.model
    ? [
        {
          id: "",
          label: `${claudeModelName(claudeDefaults.model)} (default)`,
        },
        ...MODELS.slice(1),
      ]
    : MODELS;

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
            ...(model && { model }),
            useWorktree,
            ...(useWorktree && { featureName }),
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
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className="text-nx-t3 text-[13px] font-medium">Model</span>
              <select
                data-todo-start-model
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="bg-nx-b2 border-nx-ln nx-desk:h-[32px] nx-desk:text-[length:var(--nx-fs)] h-[44px] min-w-0 rounded-[10px] border px-2.5 text-[15px]"
              >
                {models.map((m) => (
                  <option key={m.id || "default"} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex min-w-0 flex-col gap-1.5">
              <label
                className={cn(
                  "flex min-h-[44px] cursor-pointer items-center gap-2.5",
                  !canWorktree && "cursor-default opacity-60"
                )}
              >
                <input
                  type="checkbox"
                  data-todo-start-worktree
                  checked={useWorktree}
                  disabled={!canWorktree}
                  onChange={(e) => setWorktree(e.target.checked)}
                  className="accent-primary h-4 w-4 flex-none"
                />
                <span className="nx-desk:text-[length:var(--nx-fs)] min-w-0 flex-1 text-[15px]">
                  Work in its own worktree
                </span>
              </label>
              {!canWorktree && (
                <p className="text-nx-t3 text-[13px]">
                  Pick a project to give it its own worktree.
                </p>
              )}
              {useWorktree && (
                <label className="flex min-w-0 flex-col gap-1">
                  <span className="text-nx-t3 text-[13px]">
                    On a new branch:{" "}
                    <span className="font-mono [overflow-wrap:anywhere]">
                      {branchForFeature(featureName)}
                    </span>
                  </span>
                  <input
                    aria-label="Branch"
                    data-todo-start-branch
                    value={branch}
                    maxLength={50}
                    onChange={(e) => setBranch(e.target.value)}
                    className="bg-nx-b2 border-nx-ln nx-desk:h-[32px] nx-desk:text-[length:var(--nx-fs)] h-[44px] min-w-0 rounded-[10px] border px-2.5 font-mono text-[15px]"
                  />
                </label>
              )}
            </div>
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
