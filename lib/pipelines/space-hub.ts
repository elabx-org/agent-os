/**
 * The hub's side of a pipeline run's one copy of the code: telling the
 * server that holds it how the run ended (so a passed run's copy goes and a
 * failed or stopped run's is kept a while), and asking whether a kept copy
 * is still there before "run again from a step". What a machine answers is
 * read only in the known shapes, its time clamped (space-wire.ts). Hub
 * only. Server only.
 */

import { HERE } from "../commands/types";
import { caller } from "../jobs/hub";
import { linkHub } from "../link/server";
import { endSpace, spaceState } from "./space";
import { cleanSpaceAnswer } from "./space-wire";
import * as store from "./store";
import type { PipelineRunRow, SpaceAnswer } from "./types";

const online = (machineId: string) =>
  linkHub().presence(machineId) === "online";

/** The holder's answer, read and clamped; null when it couldn't be had */
async function ask(
  row: Pick<PipelineRunRow, "id" | "machine_id">,
  method: "GET" | "DELETE",
  keep: boolean,
  now: number
): Promise<SpaceAnswer | null> {
  if (row.machine_id === HERE) {
    return method === "GET"
      ? spaceState(row.id, now)
      : await endSpace(row.id, keep, now);
  }
  if (!online(row.machine_id)) return null;
  const path =
    method === "GET"
      ? `/pipeline/${row.id}`
      : `/pipeline/${row.id}?keep=${keep ? 1 : 0}`;
  try {
    const got = await caller(row.machine_id).json<unknown>(method, path);
    return cleanSpaceAnswer(got, now);
  } catch {
    return null;
  }
}

/**
 * A shared run ended: its holder is told, once (retried while it is
 * offline). Keeps what the holder said for the run page
 */
export async function endSpaceFor(
  row: PipelineRunRow,
  now = Date.now()
): Promise<void> {
  if (row.space !== "shared" || row.space_told === 1) return;
  const fresh = store.runRow(row.id) ?? row;
  if (fresh.state === "running") return;
  const answer = await ask(fresh, "DELETE", fresh.state !== "passed", now);
  if (!answer) return;
  store.setSpaceUntil(
    row.id,
    answer.state === "kept" && answer.until ? answer.until : 0,
    true
  );
}

/** Whether the run's kept copy is still there: its until, or null */
export async function keptUntil(
  row: PipelineRunRow,
  now = Date.now()
): Promise<number | null> {
  const answer = await ask(row, "GET", true, now);
  if (!answer) return null;
  const until =
    answer.state === "kept" && answer.until && answer.until > now
      ? answer.until
      : null;
  store.setSpaceUntil(row.id, until ?? 0, false);
  return until;
}

const tried = new Map<string, number>();
const RETRY_MS = 30_000;
const UNTOLD_MS = 24 * 60 * 60 * 1000;

/** Ended runs whose holder wasn't told yet: told when it is online, now and then */
export async function tellUntold(now = Date.now()): Promise<number> {
  const rows = store.untoldEnds(now - UNTOLD_MS);
  for (const row of rows) {
    if ((tried.get(row.id) ?? 0) > now - RETRY_MS) continue;
    tried.set(row.id, now);
    await endSpaceFor(row, now).catch((error) =>
      console.error("[pipelines] tell", row.id, error)
    );
  }
  if (tried.size > 500) tried.clear();
  return store.untoldEnds(now - UNTOLD_MS).length;
}
