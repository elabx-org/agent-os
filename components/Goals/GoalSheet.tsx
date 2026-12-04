"use client";

import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PILL, useFoldStyle } from "@/components/Runs/PipelineConfirm";
import { useHubWrite } from "@/data/automations";
import { useViewport } from "@/hooks/useViewport";
import type { Session } from "@/lib/db";
import { durationText } from "@/lib/goals/rules";
import {
  CEILING_CHOICES,
  CEILING_DEFAULT,
  GOAL_TEXT_MAX,
  MINUTE_CHOICES,
  MINUTES_DEFAULT,
  TURNS_DEFAULT,
  TURNS_MAX,
  TURNS_MIN,
} from "@/lib/goals/types";
import { MODE_LABELS, normalizeMode } from "@/lib/permission-mode";
import { cn } from "@/lib/utils";

const FIELD =
  "bg-nx-b2 border-nx-ln nx-desk:h-[32px] nx-desk:text-[length:var(--nx-fs)] h-[44px] min-w-0 rounded-[10px] border px-2.5 text-[15px]";
const LABEL = "text-nx-t3 text-[13px] font-medium";

/**
 * Set a goal: what the chat should get done and its hard limits (turns,
 * time, a ceiling on the usage window). Nothing is sent until Set goal;
 * AgentOS then sends the first turn once the chat is idle
 */
export function GoalSheet({
  session,
  open,
  onClose,
}: {
  session: Session;
  open: boolean;
  onClose: () => void;
}) {
  const { isTouch } = useViewport();
  const foldStyle = useFoldStyle();
  const write = useHubWrite();
  const [text, setText] = useState("");
  const [turns, setTurns] = useState(TURNS_DEFAULT);
  const [minutes, setMinutes] = useState<number>(MINUTES_DEFAULT);
  const [ceiling, setCeiling] = useState<number>(CEILING_DEFAULT);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLine(null);
    setBusy(false);
  }, [open]);

  const mode = normalizeMode(session.permission_mode);
  const permission = mode ? MODE_LABELS[mode] : "the agent's default";
  const tooLong = text.length > GOAL_TEXT_MAX;

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setLine(null);
    const result = await write("/api/goals", "POST", {
      sessionId: session.id,
      text,
      maxTurns: turns,
      maxMinutes: minutes,
      usageCeiling: ceiling,
    });
    setBusy(false);
    if (!result.ok) {
      setLine(result.line);
      return;
    }
    setText("");
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={!isTouch}
        style={foldStyle}
        className="nx-desk:max-w-[480px] max-h-[min(88vh,820px)] gap-4 overflow-y-auto after:hidden sm:max-w-[480px]"
        data-goal-sheet
      >
        <DialogHeader className="text-left">
          <DialogTitle>Set a goal</DialogTitle>
          <DialogDescription className="text-nx-t2 text-[14px]">
            AgentOS sends this chat its next turn each time it finishes, until
            it says the goal is met or a limit is reached.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={LABEL}>Goal</span>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={3}
              placeholder="Every layout test passes on closed and open Duo"
              className="bg-nx-b2 border-nx-ln nx-desk:text-[length:var(--nx-fs)] min-h-[88px] min-w-0 rounded-[10px] border px-2.5 py-2 text-[15px]"
            />
            {tooLong && (
              <span className="text-nx-bad text-[13px]">
                That is {text.length - GOAL_TEXT_MAX} characters too long.
              </span>
            )}
          </label>
          <div className="grid min-w-0 grid-cols-1 gap-3 min-[420px]:grid-cols-3">
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className={LABEL}>Up to</span>
              <select
                value={turns}
                onChange={(e) => setTurns(Number(e.target.value))}
                className={FIELD}
              >
                {Array.from(
                  { length: TURNS_MAX - TURNS_MIN + 1 },
                  (_, i) => i + TURNS_MIN
                ).map((n) => (
                  <option key={n} value={n}>
                    {n} turn{n === 1 ? "" : "s"}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className={LABEL}>Or for</span>
              <select
                value={minutes}
                onChange={(e) => setMinutes(Number(e.target.value))}
                className={FIELD}
              >
                {MINUTE_CHOICES.map((m) => (
                  <option key={m} value={m}>
                    {durationText(m * 60_000)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className={LABEL}>Stop at usage</span>
              <select
                value={ceiling}
                onChange={(e) => setCeiling(Number(e.target.value))}
                className={FIELD}
              >
                {CEILING_CHOICES.map((c) => (
                  <option key={c} value={c}>
                    {c}%
                  </option>
                ))}
              </select>
            </label>
          </div>
          <ul className="text-nx-t2 nx-desk:text-[length:var(--nx-fs-sm)] flex list-disc flex-col gap-1 pl-5 text-[14px]">
            <li>A message from you always goes first, and pauses the goal.</li>
            <li>
              It stops when the chat asks you something or needs a permission.
              It never answers for you.
            </li>
            <li>
              It keeps this chat&apos;s permission ({permission}) and never
              drives a chat in Full access.
            </li>
          </ul>
          {line && (
            <p
              role="status"
              className="text-nx-bad text-[14px] [overflow-wrap:anywhere]"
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
              type="submit"
              disabled={busy || !text.trim() || tooLong}
              className={cn(PILL, "pill-primary px-5")}
            >
              {busy ? "Setting…" : "Set goal"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
