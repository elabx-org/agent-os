import { NextResponse } from "next/server";
import { ownerOnly } from "@/lib/owner-only";
import { execSync } from "child_process";
import { existsSync } from "fs";

function getClaudePath(): string {
  const home = process.env.HOME || "/config";
  const paths = [
    `${home}/.local/bin/claude`,
    "/usr/local/bin/claude",
    "/usr/bin/claude",
  ];
  for (const p of paths) {
    if (existsSync(p)) return p;
  }
  return "claude";
}

// POST /api/plugins/sync - refreshes the added marketplaces' lists. The
// user's alone, as adding one is; it installs nothing
export async function POST(request: Request) {
  const refused = ownerOnly(request);
  if (refused) return refused;
  try {
    const claude = getClaudePath();
    execSync(`${claude} plugin marketplace update`, {
      encoding: "utf-8",
      timeout: 30000,
      env: { ...process.env, HOME: process.env.HOME || "/config" },
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to sync marketplaces";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
