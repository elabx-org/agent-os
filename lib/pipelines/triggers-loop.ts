/**
 * Pipeline triggers' one server loop. Started from lib/tickers.ts on the
 * hub; with Labs' Pipeline triggers (or Pipelines, or Runs) off no timer
 * runs at all. A Labs save turns it on or off at once, and every tick
 * checks again, so the flag going off any other way stops the work within
 * a tick. Ticks never overlap. Server only.
 */

import { getFlag, onFlagsSaved, tickersDisabled } from "../flags";
import { isMachineMode } from "../link/machine";
import { context } from "../runs/server";
import {
  liveTriggerDeps,
  onTriggerChange,
  triggersOn,
  triggersPass,
} from "./triggers-hub";

/** How often it looks; AGENTOS_TRIGGERS_TICK_MS shortens it for a test */
export function tickMs(): number {
  const raw = Number(process.env.AGENTOS_TRIGGERS_TICK_MS);
  return Number.isFinite(raw) && raw >= 1000 ? Math.min(raw, 60_000) : 20_000;
}

interface LoopState {
  timer: ReturnType<typeof setInterval> | null;
  busy: boolean;
  hooked: boolean;
}

const shared = globalThis as unknown as {
  __agentosTriggersLoop?: LoopState;
};
const state = (): LoopState =>
  (shared.__agentosTriggersLoop ??= {
    timer: null,
    busy: false,
    hooked: false,
  });

const wanted = () =>
  !tickersDisabled() && !isMachineMode() && getFlag("runs") && triggersOn();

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
    const r = await triggersPass(liveTriggerDeps(context));
    if (r.started || r.failed || r.skipped || r.paused)
      console.log(
        `[triggers] started ${r.started}, failed ${r.failed}, skipped ${r.skipped}, paused ${r.paused}`
      );
  } catch (error) {
    console.error("[triggers] tick:", error);
  } finally {
    s.busy = false;
  }
}

function sync(): void {
  const s = state();
  if (wanted()) {
    if (s.timer) return;
    s.timer = setInterval(() => void tick(), tickMs());
    s.timer.unref?.();
    void tick();
  } else stop();
}

export function startTriggersLoop(): void {
  if (tickersDisabled() || isMachineMode()) return;
  const s = state();
  if (!s.hooked) {
    s.hooked = true;
    onFlagsSaved((patch) => {
      if (
        "pipelineTriggers" in patch ||
        "pipelines" in patch ||
        "runs" in patch
      )
        sync();
    });
    // A trigger turned on starts the loop if a flag save didn't
    onTriggerChange(sync);
  }
  sync();
}
