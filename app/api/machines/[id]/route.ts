import { NextResponse } from "next/server";
import { linkHub, machinesOn } from "@/lib/link/server";
import {
  machineById,
  renameMachine,
  setMachineAgents,
  setMachineAgentsRaw,
  setMachineBackup,
  setMachineCommands,
  setMachineUsesHub,
} from "@/lib/link/store";
import { forgetMachine } from "@/lib/backup/store";
import { getFlag } from "@/lib/flags";
import { cancelCommandsOn } from "@/lib/commands/hub";
import { requireUser } from "@/lib/user-proof";
import { ownerApproved } from "@/lib/owner-approval/gate";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** How long forgetting a machine waits for its command runs to be told to stop */
const FORGET_WAIT_MS = 10_000;

function refuse(request: Request): NextResponse | null {
  if (!machinesOn()) {
    return NextResponse.json(
      { error: "Linked machines are off" },
      { status: 404 }
    );
  }
  // Letting a computer in, or cutting it off, is the user's call
  const proof = requireUser(request);
  return proof.ok
    ? null
    : NextResponse.json(
        { error: "user_only", reason: proof.reason },
        { status: 403 }
      );
}

// PATCH /api/machines/[id] - { approve: true } lets a waiting machine in;
// { name } renames it; { agents } lets this server's sessions use it, or not;
// { agentsRaw } also lets them open a terminal there and reach its files
// (only while { agents } is on; off by default);
// { usesHub } lets its sessions use this server, or not; { backup } keeps
// copies of its sessions here, or stops (the copies stay until deleted);
// { commands } lets chats here run commands there (only while { agents } is
// on and Labs' Runs is on; off cancels what runs or waits there)
async function handlePatch(request: Request, { params }: Context) {
  const no = refuse(request);
  if (no) return no;
  const { id } = await params;
  if (!machineById(id)) {
    return NextResponse.json({ error: "No such machine" }, { status: 404 });
  }
  const body = (await request.json().catch(() => ({}))) as {
    approve?: unknown;
    name?: unknown;
    agents?: unknown;
    agentsRaw?: unknown;
    usesHub?: unknown;
    backup?: unknown;
    commands?: unknown;
  };
  if (typeof body.commands === "boolean" && !getFlag("runs")) {
    return NextResponse.json(
      { error: "Runs are off. Turn them on in Labs." },
      { status: 404 }
    );
  }
  let cancelled = 0;
  if (typeof body.name === "string") {
    renameMachine(id, body.name);
    // It shows its own name as the server knows it
    linkHub().tellUp(id);
  }
  if (typeof body.agents === "boolean") {
    setMachineAgents(id, body.agents);
    linkHub().tellAgents(id);
    // Off takes commands with it
    if (!body.agents) {
      cancelled += await cancelCommandsOn(id, "switch_off", { tell: false });
    }
  }
  if (typeof body.agentsRaw === "boolean") {
    if (!setMachineAgentsRaw(id, body.agentsRaw)) {
      return NextResponse.json(
        {
          error:
            'Turn on "Let sessions on this server use it" for this machine first.',
        },
        { status: 409 }
      );
    }
    linkHub().tellAgents(id);
  }
  if (typeof body.commands === "boolean") {
    if (!setMachineCommands(id, body.commands)) {
      return NextResponse.json(
        {
          error:
            'Turn on "Let sessions on this server use it" for this machine first.',
        },
        { status: 409 }
      );
    }
    linkHub().tellAgents(id);
    if (!body.commands) {
      cancelled += await cancelCommandsOn(id, "switch_off", { tell: false });
    }
  }
  if (typeof body.usesHub === "boolean") {
    setMachineUsesHub(id, body.usesHub);
    linkHub().tellUp(id);
  }
  if (typeof body.backup === "boolean") {
    setMachineBackup(id, body.backup);
    linkHub().tellUp(id);
  }
  if (body.approve === true) linkHub().approve(id);
  const row = machineById(id)!;
  return NextResponse.json({
    id: row.id,
    name: row.name,
    status: row.status,
    presence: linkHub().presence(id),
    agents: row.agents === 1,
    agentsRaw: row.agents === 1 && row.agents_raw === 1,
    usesHub: row.uses_hub === 1,
    backup: row.backup === 1,
    ...(getFlag("runs")
      ? { commands: row.agents === 1 && row.commands === 1, cancelled }
      : {}),
  });
}

// DELETE /api/machines/[id] - cuts the machine off and forgets its key.
// The copies of its sessions go too, except the ones this server continued
// that it never confirmed pausing: those stay, to be paused wherever they
// turn up (lib/backup/store.ts forgetMachine)
export async function DELETE(request: Request, { params }: Context) {
  const no = refuse(request);
  if (no) return no;
  const { id } = await params;
  // Its command runs stop first, while it can still be told (a few seconds
  // at most: one that doesn't answer is not waited for)
  if (machineById(id)) {
    await Promise.race([
      cancelCommandsOn(id, "switch_off").catch(() => 0),
      new Promise((resolve) => setTimeout(resolve, FORGET_WAIT_MS).unref()),
    ]);
  }
  if (!linkHub().remove(id)) {
    return NextResponse.json({ error: "No such machine" }, { status: 404 });
  }
  await forgetMachine(id).catch((error) =>
    console.error("[machines] dropping its copies:", error)
  );
  return NextResponse.json({ success: true });
}

export const PATCH = ownerApproved(handlePatch);
