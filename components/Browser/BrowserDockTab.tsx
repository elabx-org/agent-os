"use client";

import type { Session } from "@/lib/db";
import { BrowserPanel } from "./BrowserPanel";

/** The dock's Browser tab (the new look on the desktop and the Mac app) */
export function BrowserDockTab({ session }: { session: Session }) {
  return <BrowserPanel session={session} variant="dock" />;
}
