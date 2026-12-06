"use client";

import type { Session } from "@/lib/db";
import { SimulatorPanel } from "./SimulatorPanel";

/** The dock's Simulator tab (the new look on the desktop and the Mac app) */
export function SimulatorDockTab({ session }: { session: Session }) {
  return <SimulatorPanel variant="dock" session={session.id} />;
}
