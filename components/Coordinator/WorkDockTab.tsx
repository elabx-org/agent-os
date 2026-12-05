"use client";

import type { Session } from "@/lib/db";
import { WorkPanel } from "./WorkPanel";

/** The dock's Work tab (the new look on the desktop and the Mac app) */
export function WorkDockTab({ session }: { session: Session }) {
  return <WorkPanel session={session} variant="dock" />;
}
