"use client";

import { useEffect } from "react";
import { useFlag } from "@/hooks/useFlags";
import { setSimOpener, simStore } from "@/stores/simulator";
import { useOpenSimulator } from "./SimulatorMenuItem";

/**
 * Whether the column's More lists Simulator (the Duo's header has no menu
 * of its own), and how it opens from there. Nothing at all with Labs' iOS
 * Simulator off
 */
export function SimulatorAvailability() {
  const on = useFlag("simulator");
  if (!on) return null;
  return <SimulatorAvailabilityOn />;
}

function SimulatorAvailabilityOn() {
  const open = useOpenSimulator();
  const available = !!open;
  useEffect(() => {
    simStore.available = available;
    setSimOpener(open);
  });
  useEffect(
    () => () => {
      simStore.available = false;
      setSimOpener(null);
    },
    []
  );
  return null;
}
