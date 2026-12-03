"use client";

import { useEffect } from "react";
import type { PageProps } from "@/components/WorkspacePage/pages";
import { loadSim, setSimDevice, setSimTarget } from "@/stores/simulator";
import { SimulatorPanel } from "./SimulatorPanel";

/**
 * The simulator as a page: the phone, the closed Duo, and the desktop
 * without the dock (the old look). page.target and page.udid choose the Mac
 * and the simulator it opens on
 */
export function SimulatorPage({ page }: PageProps<"simulator">) {
  useEffect(() => {
    loadSim();
    if (page.target) setSimTarget(page.target);
    if (page.target && page.udid) setSimDevice(page.target, page.udid);
  }, [page.target, page.udid]);
  return <SimulatorPanel variant="page" />;
}
