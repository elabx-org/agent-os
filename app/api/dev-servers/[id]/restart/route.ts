import { NextRequest, NextResponse } from "next/server";
import { restartServer } from "@/lib/dev-servers";
import { ownerDoor } from "@/lib/owner-doors-http";

// POST /api/dev-servers/[id]/restart - Restart a server
async function handlePost(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const server = await restartServer(id);
    return NextResponse.json({ server });
  } catch (error) {
    console.error("Error restarting dev server:", error);
    return NextResponse.json(
      { error: "Failed to restart dev server" },
      { status: 500 }
    );
  }
}

// Labs' owner-only terminal and files (lib/owner-doors.ts)
export const POST = ownerDoor(handlePost);
