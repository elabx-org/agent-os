/**
 * The hub's real GrantDeps (lib/sim/chat-grants.ts): its database, its
 * sessions, its linked Macs and the own call down the link to a Mac's
 * /api/link/inbox/sim/temp/<op>; and the minute's upkeep. Server only.
 */
import { uploader } from "../backup/hub-send";
import { getDb, queries, type Session } from "../db";
import { linkHub } from "../link/server";
import { machineById } from "../link/store";
import { CAP_SIM_TEMP } from "../link/sim-word";
import { dropChatUse } from "./chat-hub";
import { anyGrants, sweepGrants, type GrantDeps } from "./chat-grants";

export function realGrantDeps(): GrantDeps {
  return {
    db: getDb(),
    now: () => Date.now(),
    sessionName: (id) => {
      const s = queries.getSession(getDb()).get(id) as Session | undefined;
      return s ? (s.name ?? "") : null;
    },
    machine: (id) => {
      const m = machineById(id);
      if (!m || m.status !== "approved") return null;
      const hub = linkHub();
      return {
        name: m.name,
        online: hub.presence(id) === "online",
        temp: hub.hasCap(id, CAP_SIM_TEMP) === true,
      };
    },
    macTemp: async (machineId, op, body) => {
      const data = Buffer.from(JSON.stringify(body));
      const { upload } = uploader(machineId);
      const r = await upload(
        {
          method: "POST",
          path: `/api/link/inbox/sim/temp/${op}`,
          headers: {
            "content-type": "application/json",
            "content-length": String(data.length),
          },
          body: data,
        },
        { maxBytes: 16 * 1024, idleMs: 120_000 }
      );
      let json: unknown = null;
      try {
        json = JSON.parse(r.body.toString("utf8"));
      } catch {
        json = null;
      }
      return { status: r.status, json };
    },
    onEnded: (session, machineId) => dropChatUse(session, machineId),
  };
}

const SWEEP_MS = 60_000;

/**
 * On the hub: at start, every temporary simulator a grant still records is
 * deleted (a crash or restart left it; tried again each minute while its
 * Mac is away), and then the grants' upkeep runs every minute. No query
 * beyond one SELECT while there are no grants
 */
export function startSimGrants(): void {
  const startedAt = Date.now();
  let first = true;
  let busy = false;
  const run = () => {
    if (busy) return;
    try {
      const deps = realGrantDeps();
      if (!anyGrants(deps.db)) {
        first = false;
        return;
      }
      const startup = first;
      first = false;
      busy = true;
      sweepGrants(deps, startup ? startedAt : undefined)
        .catch((error) => console.error("[sim] chat grants:", error))
        .finally(() => (busy = false));
    } catch (error) {
      console.error("[sim] chat grants:", error);
    }
  };
  // Soon after the start, once the Macs have had time to link again
  setTimeout(run, 20_000).unref();
  setInterval(run, SWEEP_MS).unref();
}
