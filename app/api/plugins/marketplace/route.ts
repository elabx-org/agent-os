import { NextRequest, NextResponse } from "next/server";
import { execFileSync } from "child_process";
import { existsSync } from "fs";
import { ownerOnly } from "@/lib/owner-only";
import { ownerApproved } from "@/lib/owner-approval/gate";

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

// POST /api/plugins/marketplace - Add a marketplace. The user's alone
// (Claude settings, Plugins): it changes what code Claude can load
async function handlePost(request: NextRequest) {
  const refused = ownerOnly(request);
  if (refused) return refused;
  try {
    const { repo } = await request.json();

    if (!repo || typeof repo !== "string") {
      return NextResponse.json({ error: "repo is required" }, { status: 400 });
    }

    // Validate it looks like a GitHub repo (owner/name)
    if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) {
      return NextResponse.json(
        { error: "Invalid repo format. Use owner/repo-name" },
        { status: 400 }
      );
    }

    const claude = getClaudePath();
    execFileSync(claude, ["plugin", "marketplace", "add", repo], {
      encoding: "utf-8",
      timeout: 30000,
      env: { ...process.env, HOME: process.env.HOME || "/config" },
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to add marketplace";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// DELETE /api/plugins/marketplace - Remove a marketplace. The user's alone
export async function DELETE(request: NextRequest) {
  const refused = ownerOnly(request);
  if (refused) return refused;
  try {
    const { name } = await request.json();

    if (!name || typeof name !== "string") {
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }

    const claude = getClaudePath();
    // No shell: the name goes to claude as one argument, as given
    execFileSync(claude, ["plugin", "marketplace", "remove", name], {
      encoding: "utf-8",
      timeout: 15000,
      env: { ...process.env, HOME: process.env.HOME || "/config" },
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to remove marketplace";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export const POST = ownerApproved(handlePost);
