"use client";

import { useSnapshot } from "valtio";
import { useTabMachineId } from "@/data/machines";
import type { Session } from "@/lib/db";
import { HUB_TARGET } from "@/lib/machine-marker";
import { isEnded } from "@/lib/settle-types";
import { placesStore } from "@/stores/places";

/**
 * Whether a goal can be offered for this chat: Labs' Automations and goals
 * is on, the tab is on this server (goals live here), it is a Claude chat
 * that is running and not in Full access. The server checks it all again
 */
export function useGoalOffer(session: Session | null | undefined): boolean {
  const { automations } = useSnapshot(placesStore);
  const tab = useTabMachineId();
  const here = !tab || tab === HUB_TARGET;
  return (
    automations &&
    here &&
    !!session &&
    (session.agent_type || "claude") === "claude" &&
    !isEnded(session) &&
    session.permission_mode !== "bypassPermissions" &&
    !session.auto_approve
  );
}

/** Goals are read for chats on this server only */
export function useGoalsHere(): boolean {
  const { automations } = useSnapshot(placesStore);
  const tab = useTabMachineId();
  return automations && (!tab || tab === HUB_TARGET);
}
