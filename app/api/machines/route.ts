import { NextResponse } from "next/server";
import { matchCode } from "@/lib/link/keys";
import {
  CAP_COMMANDS,
  CAP_MARKS,
  CAP_UP,
  type PinStage,
} from "@/lib/link/protocol";
import { linkHub, machinesOn, ownSha } from "@/lib/link/server";
import {
  commandsOn,
  listMachines,
  machineCaps,
  serverName,
} from "@/lib/link/store";
import { getFlag } from "@/lib/flags";
import { commandsHere } from "@/lib/commands/switch";
import { copySummary } from "@/lib/backup/views";

export const dynamic = "force-dynamic";

function identityOf(
  identity: {
    stage: PinStage | null;
    from: number | null;
    sealed: boolean;
  } | null,
  seen: number | null | undefined
): {
  hubIdentity: PinStage | null;
  hubIdentityFrom: number | null;
  hubIdentityLost: boolean;
} {
  return identity?.stage
    ? {
        hubIdentity: identity.stage,
        hubIdentityFrom: identity.from,
        hubIdentityLost: false,
      }
    : {
        hubIdentity: null,
        hubIdentityFrom: null,
        // Connected on a link this server didn't prove itself on, by a
        // machine that checked it before (an older version, or interference)
        hubIdentityLost: !!identity && !identity.sealed && seen != null,
      };
}

// GET /api/machines - the machines linked to this AgentOS and whether each
// is connected. { enabled: false } when the feature is off.
export async function GET() {
  if (!machinesOn()) {
    return NextResponse.json({ enabled: false, machines: [] });
  }
  const hub = linkHub();
  const sha = ownSha();
  const machines = listMachines();
  const copies = await Promise.all(machines.map((m) => copySummary(m.id)));
  // Command runs (lib/commands): only with Labs' Runs on
  const runs = getFlag("runs");
  return NextResponse.json(
    {
      enabled: true,
      // What the user calls this server, null when they gave it no name
      serverName: serverName(),
      // Chats may run commands on this server itself (the user's switch)
      ...(runs ? { commandsHere: commandsHere() } : {}),
      machines: machines.map((m, i) => ({
        id: m.id,
        name: m.name,
        status: m.status,
        presence: hub.presence(m.id),
        platform: m.platform,
        // Shown beside a waiting machine, to match the code on its screen
        code: m.status === "pending" ? matchCode(m.public_key) : null,
        signedInAs: m.signed_in_as,
        createdAt: m.created_at,
        lastSeen: m.last_seen,
        sameVersion: !sha || !m.sha ? null : m.sha === sha,
        // It runs a newer version and won't go back to this one by itself
        // (lib/link/update-rules.ts); only while it's connected
        aheadOfServer: !!sha && m.sha !== sha && hub.heldBack(m.id) === sha,
        // Sessions on this server may use it (the user's switch)
        agents: m.agents === 1,
        // And they may also open a terminal there and reach its files
        agentsRaw: m.agents === 1 && m.agents_raw === 1,
        // Its sessions may use this server (the other switch)
        usesHub: m.uses_hub === 1,
        // It can ask this server at all; null while it's offline
        up: hub.hasCap(m.id, CAP_UP),
        // Its AgentOS honours the owner's snoozes from here (marks1), as
        // its last hello said, so it is known while it is offline
        snoozeSync: machineCaps(m).includes(CAP_MARKS),
        // How it holds this server's identity (lib/link/hub-pin.ts): null
        // while offline or when it doesn't check it (an older version)
        ...identityOf(hub.identityOf(m.id), m.identity_seen),
        // Chats here may run commands there (the user's switch, only with
        // agents on), and whether its AgentOS can; null while offline
        ...(runs
          ? {
              commands: commandsOn(m),
              commandsReady: hub.hasCap(m.id, CAP_COMMANDS),
            }
          : {}),
        // Copies of its sessions kept here (lib/backup), and the switch
        ...copies[i],
      })),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
