"use client";

import { useState } from "react";
import { Smartphone } from "lucide-react";
import { simDevices } from "@/data/simulator";
import { useFlag } from "@/hooks/useFlags";
import {
  WATCH_SIM_WORDS,
  pickRunSim,
  simWatchOf,
} from "@/lib/pipelines/sim-watch";
import type { PipelineStepFacts } from "@/lib/pipelines/types";
import { cn } from "@/lib/utils";
import { openSimulator, setSimDevice, setSimTarget } from "@/stores/simulator";

/**
 * "Watch the simulator" under a running pipeline step that uses the run's
 * simulator: opens the live simulator on the run's machine with the run's
 * own simulator chosen (lib/pipelines/sim-watch.ts). Nothing with Labs' iOS
 * Simulator off, or once the step isn't running
 */
export function WatchSimButton({
  facts,
  run,
  machine,
  touch,
}: {
  facts: PipelineStepFacts;
  /** The run's pl_ id */
  run: string;
  machine: { id: string; name: string };
  touch: boolean;
}) {
  const simOn = useFlag("simulator");
  const [busy, setBusy] = useState(false);
  const watch = simWatchOf({
    simOn,
    usesSimulator: !!facts.usesSimulator,
    state: facts.state,
    run,
    machineId: machine.id,
  });
  if (!watch) return null;
  const open = async () => {
    setBusy(true);
    setSimTarget(watch.target);
    try {
      const view = await simDevices({
        id: watch.target,
        kind: watch.target === "here" ? "here" : "machine",
      });
      const d = pickRunSim(view.devices ?? [], watch.namePrefix);
      if (d) setSimDevice(watch.target, d.udid);
    } catch {
      // The panel says what is wrong with that Mac
    }
    setBusy(false);
    openSimulator();
  };
  return (
    <button
      type="button"
      data-run-watch-sim=""
      aria-label={WATCH_SIM_WORDS.aria(
        machine.id === "hub" ? "this server" : machine.name
      )}
      onClick={() => void open()}
      disabled={busy}
      className={cn(
        "pill pill-secondary focus-visible:ring-ring flex max-w-full items-center gap-1.5 self-start focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
        touch
          ? "h-[44px] px-4 text-[15px]"
          : "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
      )}
    >
      <Smartphone aria-hidden className="h-4 w-4 flex-none" />
      <span className="truncate">{WATCH_SIM_WORDS.button}</span>
    </button>
  );
}
