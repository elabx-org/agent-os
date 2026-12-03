"use client";

import { ChevronRight, Smartphone } from "lucide-react";
import { useSnapshot } from "valtio";
import { useSimChatUses } from "@/data/simulator";
import { useFlag } from "@/hooks/useFlags";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { CHAT_TEXT, signWords } from "@/lib/sim/client/chat-view";
import type { SimChatUse } from "@/lib/sim/chat-types";
import { cn } from "@/lib/utils";
import {
  openSimulator,
  setSimDevice,
  setSimTarget,
  simStore,
} from "@/stores/simulator";

type Variant = "row" | "card" | "pill" | "chip";

/** A small live dot: the words say what is going on, the dot only marks it */
function LiveDot() {
  return (
    <span
      aria-hidden
      className="bg-nx-ok h-1.5 w-1.5 flex-none rounded-full motion-safe:animate-pulse"
    />
  );
}

function open(use: SimChatUse) {
  setSimTarget(use.machineId);
  setSimDevice(use.machineId, use.device);
  openSimulator();
}

/**
 * The sign outside the simulator panel while a chat uses a simulator on a
 * linked Mac: a row above the sidebar's places ("row"), a card on the home
 * ("card"), a pill under a session's title on the phone and the Duo
 * ("pill"), and a smaller pill under the focused session's title on the
 * desktop while the sidebar's row is out of sight ("chip"). It opens the simulator on that Mac and device. Nothing at all
 * with Labs' iOS Simulator off, and nothing while no chat uses one
 */
export function SimChatSign({
  variant,
  className,
}: {
  variant: Variant;
  className?: string;
}) {
  const on = useFlag("simulator");
  if (!on) return null;
  return <SimChatSignOn variant={variant} className={className} />;
}

function SimChatSignOn({
  variant,
  className,
}: {
  variant: Variant;
  className?: string;
}) {
  const { data } = useSimChatUses();
  const newLook = useFlag("newLook");
  const mode = useLayoutMode();
  const { deskSign } = useSnapshot(simStore);
  const words = signWords(data?.uses ?? [], data?.allowedMacs ?? 2);
  if (!words) return null;
  if (variant === "pill" && mode === "desktop") return null;

  // The desktop's title bar: the pill's look, a size smaller, only while
  // the sidebar's row is out of sight
  if (variant === "chip") {
    if (mode !== "desktop" || !deskSign) return null;
    return (
      <div className={cn("flex min-w-0 px-3 pb-1.5", className)}>
        <button
          type="button"
          data-sim-chat-sign="chip"
          onClick={() => open(words.open)}
          aria-label={words.aria}
          title={words.line + (words.where ?? "")}
          className="bg-secondary text-foreground hover:bg-accent flex h-7 max-w-full min-w-0 items-center gap-2 rounded-full px-2.5 text-[12px] font-medium"
        >
          <LiveDot />
          <Smartphone aria-hidden className="h-3.5 w-3.5 flex-none" />
          {words.pill ? (
            <span className="flex min-w-0">
              <span className="min-w-0 truncate">{words.pill.name}</span>
              <span className="flex-none whitespace-pre">
                {words.pill.tail}
              </span>
            </span>
          ) : (
            <span className="min-w-0 truncate">{words.short}</span>
          )}
        </button>
      </div>
    );
  }

  if (variant === "pill")
    return (
      <div
        className={cn(
          "flex min-w-0 pr-3 pb-1.5 pl-[calc(1rem+env(safe-area-inset-left))]",
          className
        )}
      >
        <button
          type="button"
          data-sim-chat-sign="pill"
          onClick={() => open(words.open)}
          aria-label={words.aria}
          className="bg-secondary text-foreground active:bg-accent flex h-[38px] max-w-full min-w-0 items-center gap-2 rounded-full px-3 text-[13px] font-medium"
        >
          <LiveDot />
          <Smartphone aria-hidden className="h-4 w-4 flex-none" />
          {words.pill ? (
            // The chat's name gives way first: what it is doing always shows
            <span className="flex min-w-0">
              <span className="min-w-0 truncate">{words.pill.name}</span>
              <span className="flex-none whitespace-pre">
                {words.pill.tail}
              </span>
            </span>
          ) : (
            <span className="min-w-0 truncate">{words.short}</span>
          )}
        </button>
      </div>
    );

  if (variant === "card")
    return (
      <button
        type="button"
        data-sim-chat-sign="card"
        onClick={() => open(words.open)}
        aria-label={words.aria}
        className={cn(
          "bg-card active:bg-accent hover:bg-secondary flex min-h-[56px] w-full min-w-0 items-center gap-3 rounded-2xl px-3 py-2.5 text-left",
          className
        )}
      >
        <span
          aria-hidden
          className="bg-secondary text-foreground/80 grid h-9 w-9 flex-none place-items-center rounded-xl"
        >
          <Smartphone className="h-[18px] w-[18px]" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          {/* The chat's name on its own line, so a long one never hides
              what it is doing: "Using iPhone Air on Mac Studio" below */}
          <span className="flex min-w-0 items-center gap-2">
            <LiveDot />
            <span className="min-w-0 truncate text-[15px] font-medium">
              {words.pill ? words.head : words.line}
            </span>
          </span>
          <span className="text-muted-foreground truncate text-[13px]">
            {words.pill
              ? `Using ${words.open.deviceName} on ${words.open.machineName}`
              : CHAT_TEXT.openSimulator}
          </span>
        </span>
        <ChevronRight
          aria-hidden
          className="text-muted-foreground h-4 w-4 flex-none"
        />
      </button>
    );

  // The sidebar's row, in the look of its neighbours: two short lines, so
  // the chat and the device both show in a narrow sidebar
  return (
    <div className={cn("flex-none", className)}>
      <button
        type="button"
        data-sim-chat-sign="row"
        onClick={() => open(words.open)}
        aria-label={words.aria}
        title={words.line + (words.where ?? "")}
        className={cn(
          "flex min-h-[44px] w-full min-w-0 items-center gap-2.5 py-1.5 text-left",
          newLook
            ? "bg-nx-b2 hover:bg-nx-b3 rounded-[var(--nx-row-radius)] px-2.5 text-[length:var(--nx-fs)]"
            : "bg-card hover:bg-secondary rounded-[10px] px-2.5 text-sm"
        )}
      >
        <Smartphone aria-hidden className="h-4 w-4 flex-none" />
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="truncate font-medium">{words.head}</span>
          <span
            className={cn(
              "text-muted-foreground truncate",
              newLook ? "text-[length:var(--nx-fs-xs)]" : "text-xs"
            )}
          >
            {words.sub}
          </span>
        </span>
        <LiveDot />
      </button>
    </div>
  );
}
