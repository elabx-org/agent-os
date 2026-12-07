/**
 * Labs' Automations and goals: the one server loop. Started from
 * lib/tickers.ts on the hub; with the flag off no timer runs at all. A
 * Labs save turns it on or off at once (onFlagsSaved), and every tick
 * checks the flag again, so the flag going off any other way stops the
 * work within a tick. Ticks never overlap: a slow one makes the next skip.
 * Each tick: the automations that are due, the runs whose chats went quiet
 * unseen, then every goal. A run's chat finishing its turn comes from the
 * session watch's edges (lib/automations/finish.ts). Server only.
 */

import { getFlag, onFlagsSaved, tickersDisabled } from "@/lib/flags";
import { isMachineMode } from "@/lib/link/machine";
import { goalsPass } from "@/lib/goals/runner";
import { liveGoalDeps } from "@/lib/goals/server";
import { onEdge, startSessionWatch, wantWatch } from "@/lib/session-watch";
import { onRunChatEdge, sweepRunChats } from "./finish";
import { automationsPass } from "./runner";
import { liveRunnerDeps } from "./server";

/** How often it looks; AGENTOS_AUTOMATIONS_TICK_MS shortens it for a test */
export function tickMs(): number {
  const raw = Number(process.env.AGENTOS_AUTOMATIONS_TICK_MS);
  return Number.isFinite(raw) && raw >= 1000 ? Math.min(raw, 60_000) : 20_000;
}

interface LoopState {
  timer: ReturnType<typeof setInterval> | null;
  busy: boolean;
  hooked: boolean;
}

// On globalThis, as the other tickers: one loop per process
const shared = globalThis as unknown as {
  __agentosAutomationsLoop?: LoopState;
};
const state = (): LoopState =>
  (shared.__agentosAutomationsLoop ??= {
    timer: null,
    busy: false,
    hooked: false,
  });

const wanted = () =>
  !tickersDisabled() && !isMachineMode() && getFlag("automations");

function stop(): void {
  const s = state();
  if (s.timer) clearInterval(s.timer);
  s.timer = null;
}

export async function tick(): Promise<void> {
  const s = state();
  if (s.busy) return;
  if (!wanted()) return stop();
  s.busy = true;
  try {
    const autos = await automationsPass(liveRunnerDeps());
    if (autos.started || autos.failed || autos.skipped)
      console.log(
        `[automations] started ${autos.started}, failed ${autos.failed}, skipped ${autos.skipped}`
      );
    // The flag may have gone off during a slow start
    if (!wanted()) return stop();
    await sweepRunChats();
    await goalsPass(liveGoalDeps());
  } catch (error) {
    console.error("[automations] tick:", error);
  } finally {
    s.busy = false;
  }
}

/** Starts the timer when the flag is on, stops it when off */
function sync(): void {
  const s = state();
  if (wanted()) {
    if (s.timer) return;
    s.timer = setInterval(() => void tick(), tickMs());
    s.timer.unref?.();
    void tick();
  } else stop();
}

export function startAutomationsLoop(): void {
  if (tickersDisabled() || isMachineMode()) return;
  const s = state();
  if (!s.hooked) {
    s.hooked = true;
    onFlagsSaved((patch) => {
      if ("automations" in patch) sync();
    });
    // A run's chat finishing its turn ends the run (while the flag is on)
    onEdge((edge) => {
      if (!wanted()) return;
      onRunChatEdge(edge).catch((error) =>
        console.error("[automations] finish:", error)
      );
    });
    wantWatch(wanted);
    startSessionWatch();
  }
  sync();
}
