"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Laptop, Server } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ShimmeringLoader } from "@/components/ui/skeleton";
import { startCommand, useCommandTargets } from "@/data/commands";
import { runKeys } from "@/data/runs";
import { useViewport } from "@/hooks/useViewport";
import { keepFromText } from "@/lib/commands/keep";
import {
  LIMIT_CHOICES,
  canPick,
  codeChoice,
  firstReady,
  formProblem,
  limitChoiceText,
  targetLine,
  targetStatus,
} from "@/lib/commands/screen-text";
import { HERE } from "@/lib/commands/types";
import { cn } from "@/lib/utils";
import { openSettings } from "@/stores/settingsPage";
import { openPage } from "@/stores/workspacePage";

const LABEL =
  "text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] font-semibold";

/**
 * "Run a command" (Runs): where, on whose code, the command and its time
 * limit; then the run's own page. A bottom sheet on touch, a dialog with
 * a mouse. Asks for its places and code only while open
 */
export function CommandSheet({
  open,
  onClose,
  defaultSession,
}: {
  open: boolean;
  onClose: () => void;
  /** The chat in view, when it is on this server: its code is the default */
  defaultSession: string | null;
}) {
  const { isTouch } = useViewport();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        // A sheet on touch closes by Cancel or a swipe: no small corner button
        showCloseButton={!isTouch}
        className="nx-desk:max-w-[560px] gap-4 sm:max-w-[560px]"
      >
        <DialogHeader className="text-left">
          <DialogTitle>Run a command</DialogTitle>
          <DialogDescription>
            It runs by itself, with no chat, in a throwaway copy of the code.
            You see its output live in Runs.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <CommandForm onClose={onClose} defaultSession={defaultSession} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CommandForm({
  onClose,
  defaultSession,
}: {
  onClose: () => void;
  defaultSession: string | null;
}) {
  const { isTouch } = useViewport();
  const client = useQueryClient();
  const { data, isPending, error, refetch } = useCommandTargets(true);
  const [where, setWhere] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [command, setCommand] = useState("");
  const [limit, setLimit] = useState(30);
  const [keepText, setKeepText] = useState("");
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  const targets = data?.targets ?? [];
  const sessions = data?.code.sessions ?? [];
  const projects = data?.code.projects ?? [];
  const target =
    targets.find((t) => t.id === where) ?? firstReady(targets) ?? null;
  const fallbackCode =
    defaultSession && sessions.some((s) => s.id === defaultSession)
      ? `session:${defaultSession}`
      : projects[0]
        ? `project:${projects[0].id}`
        : sessions[0]
          ? `session:${sessions[0].id}`
          : "";
  const codeValue = code ?? fallbackCode;
  const keepCheck = keepFromText(keepText);
  const keepProblem = keepCheck.ok ? null : keepCheck.error;
  const problem =
    formProblem({ target, code: codeValue, command }) ?? keepProblem;
  // Said under the command once there is one: a greyed Start says nothing
  const shownProblem =
    command.length > 0
      ? formProblem({ target, code: codeValue, command })
      : null;
  const anyReady = targets.some(canPick);

  const start = async () => {
    const pick = codeChoice(codeValue);
    if (problem || !target || !pick) return;
    setStarting(true);
    setRefused(null);
    try {
      const run = await startCommand({
        machine: target.id,
        command,
        limitMinutes: limit,
        code: pick,
        ...(keepCheck.ok && keepCheck.paths.length
          ? { keep: keepCheck.paths }
          : {}),
      });
      await client.refetchQueries({ queryKey: runKeys.all });
      toast.success(`Started on ${target.name}`);
      onClose();
      openPage({ kind: "runs", runId: `command:${run.id}` });
    } catch (e) {
      setRefused(e instanceof Error ? e.message : "It didn't start.");
    } finally {
      setStarting(false);
    }
  };

  if (isPending)
    return (
      <div aria-busy aria-label="Loading" className="flex flex-col gap-2">
        {[0, 1, 2].map((i) => (
          <ShimmeringLoader key={i} className="h-11 w-full" delayIndex={i} />
        ))}
      </div>
    );
  if (!data)
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-[15px]">
          {error instanceof Error ? error.message : "Could not load."}
        </p>
        <button
          type="button"
          onClick={() => void refetch()}
          className="pill pill-secondary nx-desk:h-[30px] h-[44px] px-4 text-[15px]"
        >
          Try again
        </button>
      </div>
    );

  const toSettings = () => {
    onClose();
    openSettings("machines");
  };

  return (
    <form
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <fieldset className="flex min-w-0 flex-col gap-1.5">
        <legend className={cn(LABEL, "mb-1.5")}>Where</legend>
        <div role="radiogroup" aria-label="Where" className="flex flex-col">
          {targets.map((t) => {
            const pickable = canPick(t);
            const picked = target?.id === t.id;
            const Icon = t.id === HERE ? Server : Laptop;
            const status = targetStatus(t);
            return (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={picked}
                disabled={!pickable}
                onClick={() => setWhere(t.id)}
                className={cn(
                  "flex min-h-[52px] w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2 text-left",
                  "nx-desk:min-h-[40px] nx-desk:rounded-[8px] focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none",
                  picked ? "bg-nx-acbg" : pickable && "hover:bg-accent",
                  !pickable && "cursor-default"
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "grid h-[18px] w-[18px] flex-none place-items-center rounded-full border-2",
                    picked ? "border-primary" : "border-muted-foreground/50"
                  )}
                >
                  {picked && (
                    <span className="bg-primary h-2 w-2 rounded-full" />
                  )}
                </span>
                <Icon
                  aria-hidden
                  className="text-muted-foreground h-4 w-4 flex-none"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span
                    className={cn(
                      "nx-desk:text-[length:var(--nx-fs)] truncate text-[15px]",
                      !pickable && "text-muted-foreground"
                    )}
                  >
                    {t.name}
                  </span>
                  <span
                    className={cn(
                      "nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]",
                      status === "update"
                        ? "text-nx-warn"
                        : "text-muted-foreground"
                    )}
                  >
                    {targetLine(t)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        {!anyReady && (
          <div className="bg-nx-b1 flex flex-col items-start gap-2 rounded-xl px-3 py-3">
            <p className="text-[14px]">
              No machine can run a command right now. Commands need the switch
              &quot;Let sessions here run commands there by themselves&quot; for
              that machine, and the machine has to be online.
            </p>
            <button
              type="button"
              onClick={toSettings}
              className="pill pill-secondary nx-desk:h-[30px] h-[38px] px-4 text-[14px]"
            >
              Open Settings
            </button>
          </div>
        )}
        {anyReady && targets.some((t) => !t.on) && (
          <button
            type="button"
            onClick={toSettings}
            className="text-nx-ac2 nx-desk:min-h-0 min-h-[38px] self-start text-[14px] font-medium hover:underline"
          >
            Turn commands on for more machines
          </button>
        )}
      </fieldset>

      <label className="flex min-w-0 flex-col gap-1.5">
        <span className={LABEL}>Code</span>
        <select
          value={codeValue}
          onChange={(e) => setCode(e.target.value)}
          className="bg-nx-b1 border-border nx-desk:h-[32px] nx-desk:text-[length:var(--nx-fs)] focus-visible:ring-ring nx-desk:rounded-[8px] h-[44px] w-full min-w-0 rounded-xl border px-3 text-[16px] focus-visible:ring-2 focus-visible:outline-none"
        >
          {sessions.length > 0 && (
            <optgroup label="Chats">
              {sessions.map((s) => (
                <option key={s.id} value={`session:${s.id}`}>
                  {s.name}
                </option>
              ))}
            </optgroup>
          )}
          {projects.length > 0 && (
            <optgroup label="Projects">
              {projects.map((p) => (
                <option key={p.id} value={`project:${p.id}`}>
                  {p.name}
                </option>
              ))}
            </optgroup>
          )}
          {sessions.length + projects.length === 0 && (
            <option value="">No chats or projects here</option>
          )}
        </select>
        <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
          {codeValue.startsWith("project:")
            ? "A throwaway copy of this project's code, with its unsaved files"
            : "A throwaway copy of this chat's code, with its unsaved files"}
        </span>
      </label>

      <label className="flex min-w-0 flex-col gap-1.5">
        <span className={LABEL}>Command</span>
        <textarea
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void start();
            }
          }}
          rows={3}
          placeholder="xcodebuild test -scheme App"
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={shownProblem ? true : undefined}
          aria-describedby={shownProblem ? "command-problem" : undefined}
          className={cn(
            "bg-nx-b1 border-border focus-visible:ring-ring nx-desk:rounded-[8px] field-sizing-content max-h-[calc(8lh+1rem)] min-h-[calc(3lh+1rem)] w-full min-w-0 resize-none rounded-xl border px-3 py-2 font-mono [overflow-wrap:anywhere] whitespace-pre-wrap focus-visible:ring-2 focus-visible:outline-none",
            isTouch ? "text-[16px]" : "text-[13px]"
          )}
        />
        {/* Why Start can't go yet, once something is typed */}
        {shownProblem && (
          <span
            id="command-problem"
            role="status"
            className="text-nx-warn nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]"
          >
            {shownProblem}
          </span>
        )}
      </label>

      <fieldset className="flex min-w-0 flex-col gap-1.5">
        <legend className={cn(LABEL, "mb-1.5")}>Time limit</legend>
        <div
          role="radiogroup"
          aria-label="Time limit"
          className="seg bg-foreground/[0.06] flex w-full"
        >
          {LIMIT_CHOICES.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={limit === m}
              onClick={() => setLimit(m)}
              className={cn(
                "nx-desk:h-[28px] nx-desk:text-[length:var(--nx-fs-sm)] focus-visible:ring-ring h-[38px] flex-1 rounded-full px-2 text-[14px] whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none",
                limit === m
                  ? "bg-background font-semibold shadow-sm"
                  : "text-muted-foreground"
              )}
            >
              {limitChoiceText(m)}
            </button>
          ))}
        </div>
        <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
          It is stopped if it runs longer.
        </span>
      </fieldset>

      <label className="flex min-w-0 flex-col gap-1.5">
        <span className={LABEL}>Keep files (optional)</span>
        <textarea
          value={keepText}
          onChange={(e) => setKeepText(e.target.value)}
          rows={3}
          placeholder="build/Feather.app"
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={keepProblem ? true : undefined}
          aria-describedby={keepProblem ? "keep-problem" : "keep-hint"}
          className={cn(
            "bg-nx-b1 border-border focus-visible:ring-ring nx-desk:rounded-[8px] field-sizing-content max-h-[calc(5lh+1rem)] min-h-[calc(3lh+1rem)] w-full min-w-0 resize-none rounded-xl border px-3 py-2 font-mono [overflow-wrap:anywhere] whitespace-pre-wrap focus-visible:ring-2 focus-visible:outline-none",
            isTouch ? "text-[16px]" : "text-[13px]"
          )}
        />
        {keepProblem ? (
          <span
            id="keep-problem"
            role="status"
            className="text-nx-warn nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]"
          >
            {keepProblem}
          </span>
        ) : (
          <span
            id="keep-hint"
            className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]"
          >
            One per line. Up to 5 files or folders, relative to the code. They
            stay on the machine for 14 days.
          </span>
        )}
      </label>

      {refused && (
        <p role="alert" className="text-nx-bad text-[14px]">
          {refused}
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 min-[440px]:flex-row min-[440px]:justify-end">
        <button
          type="button"
          onClick={onClose}
          className="pill pill-secondary nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] h-[44px] px-4 text-[15px]"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!!problem || starting}
          title={problem ?? undefined}
          className="pill pill-primary nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] h-[44px] px-5 text-[15px] disabled:opacity-50"
        >
          {starting ? "Starting…" : "Start"}
        </button>
      </div>
    </form>
  );
}
