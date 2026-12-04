"use client";

import { useState } from "react";
import { Flag, X } from "lucide-react";
import { useSnapshot } from "valtio";
import { useGoal, useHubWrite } from "@/data/automations";
import { clockText } from "@/lib/automations/rules";
import type { Session } from "@/lib/db";
import { capital, endLine, stripLine } from "@/lib/goals/rules";
import type { Goal } from "@/lib/goals/types";
import { cn } from "@/lib/utils";
import { closeGoalSheet, goalSheetStore } from "@/stores/goalSheet";
import { mobileNavStore } from "@/stores/mobileNav";
import { GoalSheet } from "./GoalSheet";
import { useGoalsHere } from "./useGoalOffer";

const BUTTON =
  "text-nx-t2 hover:bg-nx-b3 active:bg-nx-b3 hover:text-foreground nx-desk:h-[26px] nx-desk:text-[length:var(--nx-fs-sm)] flex h-[44px] min-w-[44px] flex-none items-center justify-center rounded-full px-3 text-[14px] font-medium disabled:opacity-50";

/**
 * A chat's goal, under its header: "Goal · turn 6 of 20 · stops at 14:30
 * or 80% usage" with Pause (or Resume) and End; after it ends, the result
 * and why, until closed. Nothing at all while Labs' Automations and goals
 * is off, on another machine's chat, or with no goal. Hosts the chat's
 * Set a goal sheet
 */
export function GoalStrip({ session }: { session: Session }) {
  const here = useGoalsHere();
  const { sessionId: sheetFor } = useSnapshot(goalSheetStore);
  const { nativeKeyboard } = useSnapshot(mobileNavStore);
  const query = useGoal(session.id, here);
  const goal = here ? (query.data?.goal ?? null) : null;
  const tz = query.data?.timeZone ?? "UTC";
  return (
    <>
      {goal && !nativeKeyboard && <Strip goal={goal} tz={tz} />}
      {here && (
        <GoalSheet
          session={session}
          open={sheetFor === session.id}
          onClose={closeGoalSheet}
        />
      )}
    </>
  );
}

function Strip({ goal, tz }: { goal: Goal; tz: string }) {
  const write = useHubWrite();
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const live = goal.state === "active" || goal.state === "paused";

  const act = async (action: "pause" | "resume" | "end" | "dismiss") => {
    setBusy(true);
    setLine(null);
    const result = await write(`/api/goals/${goal.id}`, "PATCH", { action });
    setBusy(false);
    if (!result.ok) setLine(result.line);
  };

  return (
    <div
      data-goal-strip={goal.state}
      className="kb-compact-hide shrink-0 pt-1 pr-[calc(0.5rem+var(--safe-right,env(safe-area-inset-right)))] pl-[calc(0.5rem+env(safe-area-inset-left))]"
    >
      <div
        className={cn(
          "bg-nx-b2 border-nx-ln flex min-w-0 items-start gap-2 rounded-[12px] border py-1.5 pr-1 pl-3",
          goal.state === "done" && "border-emerald-600/30"
        )}
      >
        <Flag
          aria-hidden
          className={cn(
            "nx-desk:mt-[5px] mt-[13px] h-4 w-4 flex-none",
            goal.state === "done"
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-nx-t3"
          )}
        />
        <div className="nx-desk:py-0.5 flex min-w-0 flex-1 flex-col py-2.5">
          <p className="nx-desk:text-[length:var(--nx-fs-sm)] text-foreground truncate text-[14px] font-medium">
            {/* Plain text: the owner's words, never HTML */}
            {goal.text}
          </p>
          <p className="text-nx-t3 nx-desk:text-[length:var(--nx-fs-sm)] text-[13px] [overflow-wrap:anywhere]">
            {live ? stripLine(goal, (t) => clockText(t, tz)) : endLine(goal)}
            {goal.why &&
              (goal.state !== "active" ? ` · ${capital(goal.why)}` : "")}
          </p>
          {line && (
            <p role="status" className="text-nx-bad text-[13px]">
              {line}
            </p>
          )}
        </div>
        {live ? (
          <div className="flex flex-none items-center">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(goal.state === "paused" ? "resume" : "pause")
              }
              className={BUTTON}
            >
              {goal.state === "paused" ? "Resume" : "Pause"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void act("end")}
              className={BUTTON}
            >
              End
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy}
            aria-label="Close the goal's result"
            onClick={() => void act("dismiss")}
            className={BUTTON}
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
