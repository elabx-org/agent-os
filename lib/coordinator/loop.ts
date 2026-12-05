/**
 * Labs' Coordinator chats: the server loop. Started from lib/tickers.ts on
 * the hub; with the flag off no timer runs at all. A Labs save turns it on
 * or off at once (onFlagsSaved), and every tick checks the flag again, so
 * the flag going off any other way stops the work within a tick. Ticks
 * never overlap: a slow one makes the next skip. Server only.
 */

import { getFlag, onFlagsSaved, tickersDisabled } from "@/lib/flags";
import { isMachineMode } from "@/lib/link/machine";
import { coordinatorPass } from "./runner";
import { liveCoordinatorDeps } from "./server";

/** How often it looks; AGENTOS_COORDINATOR_TICK_MS shortens it for a test */
export function tickMs(): number {
  const raw = Number(process.env.AGENTOS_COORDINATOR_TICK_MS);
  return Number.isFinite(raw) && raw >= 1000 ? Math.min(raw, 60_000) : 15_000;
}

interface LoopState {
  timer: ReturnType<typeof setInterval> | null;
  busy: boolean;
  hooked: boolean;
}

// On globalThis, as the other tickers: one loop per process
const shared = globalThis as unknown as {
  __agentosCoordinatorLoop?: LoopState;
};
const state = (): LoopState =>
  (shared.__agentosCoordinatorLoop ??= {
    timer: null,
    busy: false,
    hooked: false,
  });

const wanted = () =>
  !tickersDisabled() && !isMachineMode() && getFlag("coordinator");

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
    const r = await coordinatorPass(liveCoordinatorDeps());
    if (r.started || r.failed || r.ended)
      console.log(
        `[coordinator] started ${r.started}, failed ${r.failed}, ended ${r.ended}`
      );
  } catch (error) {
    console.error("[coordinator] tick:", error);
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

export function startCoordinatorLoop(): void {
  if (tickersDisabled() || isMachineMode()) return;
  const s = state();
  if (!s.hooked) {
    s.hooked = true;
    onFlagsSaved((patch) => {
      if ("coordinator" in patch) sync();
    });
  }
  sync();
}
