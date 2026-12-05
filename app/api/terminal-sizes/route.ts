import { NextResponse } from "next/server";
import { ownerOnly } from "@/lib/owner-only";
import { sizeLog } from "@/lib/terminal-claim";

/**
 * GET /api/terminal-sizes - the last 200 terminal attaches, detaches,
 * resizes and claims (time, PTY, app, columns x rows, shown), to explain a
 * tmux window that took another device's width. No terminal content. The
 * user's alone.
 */
export async function GET(request: Request) {
  const refused = ownerOnly(request);
  if (refused) return refused;
  return NextResponse.json({ events: sizeLog() });
}
