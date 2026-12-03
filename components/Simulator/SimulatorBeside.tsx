"use client";

import { PagePanel } from "@/components/ui/page-panel";
import { SimulatorPanel } from "./SimulatorPanel";

/** The open Duo: the simulator on the right page beside the chat */
export function SimulatorBeside({ onClose }: { onClose: () => void }) {
  return (
    <PagePanel
      label="Simulator"
      onClose={onClose}
      className="bg-background min-w-0 flex-1"
    >
      <SimulatorPanel variant="beside" onClose={onClose} />
    </PagePanel>
  );
}
