import { proxy } from "valtio";
import type { CardCall } from "@/lib/runs/card";

/**
 * The run_command calls each chat draws a run card for, so parallel calls
 * in one message are paired with their runs in order (lib/runs/card.ts).
 * Each card registers when it mounts and leaves when it unmounts.
 */
export const runCardsStore = proxy<{
  bySession: Record<string, Record<string, Omit<CardCall, "toolId">>>;
}>({ bySession: {} });

export function registerRunCard(sessionId: string, call: CardCall): void {
  const { toolId, ...rest } = call;
  const now = runCardsStore.bySession[sessionId]?.[toolId];
  if (
    now &&
    now.ts === rest.ts &&
    now.machine === rest.machine &&
    (now.runId ?? null) === (rest.runId ?? null)
  ) {
    return;
  }
  runCardsStore.bySession[sessionId] = {
    ...(runCardsStore.bySession[sessionId] ?? {}),
    [toolId]: rest,
  };
}

export function unregisterRunCard(sessionId: string, toolId: string): void {
  const calls = runCardsStore.bySession[sessionId];
  if (!calls || !(toolId in calls)) return;
  const { [toolId]: _gone, ...rest } = calls;
  void _gone;
  if (Object.keys(rest).length) runCardsStore.bySession[sessionId] = rest;
  else delete runCardsStore.bySession[sessionId];
}

/** A chat's registered calls, as pairCalls takes them */
export function runCardCalls(
  bySession: Readonly<
    Record<string, Readonly<Record<string, Omit<CardCall, "toolId">>>>
  >,
  sessionId: string
): CardCall[] {
  return Object.entries(bySession[sessionId] ?? {}).map(([toolId, c]) => ({
    toolId,
    ...c,
  }));
}
