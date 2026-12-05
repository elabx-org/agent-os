"use client";

import { Layers } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useCoordinatorOn, usePlanOf } from "@/data/coordinator";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { countTasks } from "@/lib/coordinator/rules";
import type { Plan } from "@/lib/coordinator/types";
import type { Session } from "@/lib/db";
import { cn } from "@/lib/utils";
import { useOpenWork } from "./useOpenWork";

/** "Coordinator · 2 need you", or "Coordinator" alone */
function tagWords(plan: Plan): { label: string; need: number } {
  const need = plan.state === "running" ? countTasks(plan.tasks).needs_you : 0;
  return {
    label: need
      ? `Coordinator · ${need} ${need === 1 ? "needs" : "need"} you`
      : "Coordinator",
    need,
  };
}

/**
 * The "Coordinator" tag of a chat that has a plan (Labs' Coordinator
 * chats, the new look): a chip among the desktop header's actions
 * ("chip"), a pill under the title on the phone and the Duo ("pill"). It
 * opens the chat's Work. Nothing for any other chat, or with the flag off
 */
export function CoordinatorTag({
  session,
  variant,
  className,
}: {
  session: Session;
  variant: "chip" | "pill";
  className?: string;
}) {
  const on = useCoordinatorOn();
  if (!on) return null;
  return <TagOn session={session} variant={variant} className={className} />;
}

function TagOn({
  session,
  variant,
  className,
}: {
  session: Session;
  variant: "chip" | "pill";
  className?: string;
}) {
  const plan = usePlanOf(session.id);
  const mode = useLayoutMode();
  const open = useOpenWork(session);
  if (!plan) return null;
  if (variant === "pill" && mode === "desktop") return null;
  const { label, need } = tagWords(plan);
  const mark = (
    <Layers
      aria-hidden
      className={cn(
        "flex-none",
        variant === "chip" ? "h-3.5 w-3.5" : "h-4 w-4",
        need ? "text-nx-warn" : "text-muted-foreground"
      )}
    />
  );
  if (variant === "chip")
    return (
      <button
        type="button"
        data-coordinator-tag="chip"
        onClick={open}
        title="Open Work"
        aria-label={`${label}. Open Work`}
        className={cn(
          "bg-secondary text-foreground hover:bg-accent flex h-9 max-w-[220px] min-w-0 shrink-0 items-center gap-1.5 self-center rounded-full px-3 text-[13px] font-medium",
          className
        )}
      >
        {mark}
        <span className="min-w-0 truncate">{label}</span>
      </button>
    );
  return (
    <div
      className={cn(
        "flex min-w-0 pr-3 pb-1.5 pl-[calc(1rem+env(safe-area-inset-left))]",
        className
      )}
    >
      <button
        type="button"
        data-coordinator-tag="pill"
        onClick={open}
        aria-label={`${label}. Open Work`}
        className="bg-secondary text-foreground active:bg-accent flex h-[38px] max-w-full min-w-0 items-center gap-2 rounded-full px-3 text-[13px] font-medium"
      >
        {mark}
        <span className="min-w-0 truncate">{label}</span>
      </button>
    </div>
  );
}

/** The session's More menu: "Work", for a coordinator chat */
export function WorkMenuItem({ session }: { session: Session }) {
  const on = useCoordinatorOn();
  if (!on) return null;
  return <WorkMenuItemOn session={session} />;
}

function WorkMenuItemOn({ session }: { session: Session }) {
  const plan = usePlanOf(session.id);
  const open = useOpenWork(session);
  if (!plan) return null;
  return (
    <>
      <DropdownMenuItem onSelect={open}>
        <Layers className="h-4 w-4" />
        Work
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}

/** Whether the chat is a coordinator now (the dock's Work tab) */
export function useIsCoordinator(sessionId: string): boolean {
  const on = useCoordinatorOn();
  const plan = usePlanOf(on ? sessionId : null);
  return on && !!plan;
}

/** How many of its workers wait for the owner (the dock tab's count) */
export function useNeedsYou(sessionId: string): number {
  const plan = usePlanOf(sessionId);
  return plan && plan.state === "running"
    ? countTasks(plan.tasks).needs_you
    : 0;
}
