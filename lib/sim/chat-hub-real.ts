/**
 * The hub's real ChatHubDeps (lib/sim/chat-hub.ts): its machines, the
 * link, its command runs and the own call down the link. Server only.
 */
import { uploader } from "../backup/hub-send";
import { here } from "../backup/peer";
import { getDb, queries, type Session } from "../db";
import { HERE } from "../commands/types";
import { commandView, findCommandTarget } from "../commands/hub";
import { parseKept, isKeptFile } from "../commands/keep";
import { jobRow } from "../jobs/store";
import { linkHub } from "../link/server";
import { commandsOn } from "../link/store";
import { serverNameOr } from "../server-name";
import type { ChatHubDeps, HubKeptItem } from "./chat-hub";
import { hubChatsOn } from "./hub-word";
import { gateCall } from "./chat-grants";
import { realGrantDeps } from "./chat-grants-real";

export function realChatHubDeps(): ChatHubDeps {
  return {
    now: () => Date.now(),
    hubName: () => serverNameOr(here().name, "the server"),
    sessionName: (id) => {
      const s =
        (queries.getSession(getDb()).get(id) as Session | undefined) ?? null;
      return s?.name ?? null;
    },
    findMachine: (wanted) => {
      const t = findCommandTarget(wanted);
      if (!t) return null;
      if (t.id === HERE || !t.machine) return "here";
      return {
        id: t.machine.id,
        name: t.machine.name,
        agents: t.machine.agents,
        commands: t.machine.commands ?? 0,
      };
    },
    presence: (id) => linkHub().presence(id),
    hasCap: (id, cap) => linkHub().hasCap(id, cap),
    commandsOn: (m) => commandsOn(m),
    chatsAllowed: (id) => hubChatsOn(id),
    gate: (call) => gateCall(call, realGrantDeps()),
    run: (id) => {
      const view = commandView(id);
      if (!view) return null;
      const kept = parseKept(jobRow(id, "sent")?.kept ?? null);
      const items: HubKeptItem[] = (kept?.items ?? [])
        .filter(isKeptFile)
        .map((i) => ({ n: i.n, path: i.path, kind: i.kind, sha256: i.sha256 }));
      return {
        machineId: view.machineId,
        sessionId: view.sessionId,
        via: view.via,
        keptState: view.kept?.state ?? "unsupported",
        items,
      };
    },
    call: async (machineId, op, body, limits) => {
      const { upload } = uploader(machineId);
      const r = await upload(
        {
          method: "POST",
          path: `/api/link/inbox/sim/${op}`,
          headers: {
            "content-type": "application/json",
            "content-length": String(body.length),
          },
          body,
        },
        limits
      );
      return { status: r.status, headers: r.headers, body: r.body };
    },
  };
}
