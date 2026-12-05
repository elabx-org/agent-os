/**
 * Labs' Usage: the background pass. Started from lib/tickers.ts on the hub
 * and on a linked machine (each reads its own transcripts); with the flag
 * off no timer runs at all, and a Labs save starts or stops it at once.
 * Passes never overlap. While a pass stops at its budget (a long history
 * read for the first time) the next one follows a moment later instead of
 * at the next tick. Server only.
 */

import { getFlag, onFlagsSaved, tickersDisabled } from "@/lib/flags";
import { runUsagePass } from "./server";

/** How often it looks; AGENTOS_USAGE_TICK_MS shortens it for a test */
export function usageTickMs(): number {
  const raw = Number(process.env.AGENTOS_USAGE_TICK_MS);
  return Number.isFinite(raw) && raw >= 1000
    ? Math.min(raw, 3600_000)
    : 5 * 60_000;
}

/**
 * The pause before the next pass while catching up: a pass works at most
 * PASS_WORK_MS (lib/usage/scan.ts), so a long history takes no more than
 * about that share of each second of the server's time
 */
const CATCH_UP_MS = 1000;

interface LoopState {
  timer: ReturnType<typeof setInterval> | null;
  followUp: ReturnType<typeof setTimeout> | null;
  busy: boolean;
  hooked: boolean;
}

const shared = globalThis as unknown as { __agentosUsageLoop?: LoopState };
const state = (): LoopState =>
  (shared.__agentosUsageLoop ??= {
    timer: null,
    followUp: null,
    busy: false,
    hooked: false,
  });

const wanted = () => !tickersDisabled() && getFlag("usage");

function stop(): void {
  const s = state();
  if (s.timer) clearInterval(s.timer);
  if (s.followUp) clearTimeout(s.followUp);
  s.timer = null;
  s.followUp = null;
}

export async function usageTick(): Promise<void> {
  const s = state();
  if (s.busy) return;
  if (!wanted()) return stop();
  s.busy = true;
  let more = false;
  try {
    const pass = await runUsagePass();
    more = pass.more;
    if (pass.read > 0)
      console.log(
        `[usage] read ${pass.read} of ${pass.files} transcripts, ${Math.round(pass.bytes / 1024)} KB${pass.more ? ", more to read" : ""}`
      );
  } catch (error) {
    console.error("[usage] pass:", error);
  } finally {
    s.busy = false;
  }
  if (more && wanted() && !s.followUp) {
    s.followUp = setTimeout(() => {
      s.followUp = null;
      void usageTick();
    }, CATCH_UP_MS);
    s.followUp.unref?.();
  }
}

function sync(): void {
  const s = state();
  if (wanted()) {
    if (s.timer) return;
    s.timer = setInterval(() => void usageTick(), usageTickMs());
    s.timer.unref?.();
    void usageTick();
  } else stop();
}

export function startUsageLoop(): void {
  if (tickersDisabled()) return;
  const s = state();
  if (!s.hooked) {
    s.hooked = true;
    onFlagsSaved((patch) => {
      if ("usage" in patch) sync();
    });
  }
  sync();
}
