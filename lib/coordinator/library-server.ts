/**
 * Labs' Coordinator chats: the Library's list, across plans. Delivered
 * files come from the store's rows (the newest version of each item); a
 * copy counts as there only when lib/coordinator/files.ts finds a regular
 * file, not a link, inside the plan's own store folder. Run outputs are the
 * files kept by command runs that a plan's worker chats on this server
 * started (a run records the chat that started it), only while Labs' Runs
 * is on. Nothing here reads a worker's folder or sends a path on this
 * server. Server only.
 */

import { getDb } from "@/lib/db";
import { getFlag } from "@/lib/flags";
import { listCommands } from "@/lib/commands/hub";
import { isKeptFileView, isKeptPicture } from "@/lib/commands/keep";
import type { CommandRun } from "@/lib/commands/types";
import { copyPresent } from "./files";
import { groupDelivered } from "./rules";
import { coordStore } from "./store";
import type { Plan, PlanTask } from "./types";
import {
  kindOf,
  type LibraryItem,
  type LibraryPlan,
  type LibraryResponse,
} from "./library";

/** Runs read per worker chat */
const RUNS_PER_WORKER = 50;

function deliveredOf(plan: Plan, task: (id: string) => PlanTask | undefined) {
  const rows = coordStore(getDb()).delivered(plan.id);
  const copies = new Map(rows.map((r) => [r.id, r.keptId]));
  return groupDelivered(rows)
    .filter((d) => d.kind === "file" && d.file && d.itemId)
    .map(async (d): Promise<LibraryItem> => {
      const t = task(d.taskId);
      const keptId = copies.get(d.itemId!) ?? null;
      const there = !!keptId && (await copyPresent(plan.id, keptId));
      const file = d.file!;
      return {
        key: `dlv:${plan.id}:${d.itemId}`,
        source: "delivered",
        name: file.name,
        path: file.path,
        kind: kindOf(file.name, file.show),
        show: file.show,
        size: file.size,
        gone: file.gone || !there,
        at: d.updatedAt,
        planId: plan.id,
        planTitle: plan.title,
        taskId: d.taskId,
        taskTitle: t?.title ?? "",
        workerSessionId: d.sessionId,
        workerName: t?.worker?.name ?? null,
        here: !t?.machine,
        itemId: d.itemId,
        versions: d.versions,
        runId: null,
        runTitle: null,
        n: null,
      };
    });
}

function runOutputsOf(plan: Plan): LibraryItem[] {
  const out: LibraryItem[] = [];
  const seen = new Set<string>();
  for (const t of plan.tasks) {
    // A worker on a linked machine starts runs there, as that machine's chat
    if (!t.worker || t.machine || seen.has(t.worker.sessionId)) continue;
    seen.add(t.worker.sessionId);
    const runs: CommandRun[] = listCommands({
      session: t.worker.sessionId,
      limit: RUNS_PER_WORKER,
    });
    for (const run of runs) {
      const kept = run.kept;
      // Only a finished keep can be read; expired or removed ones are gone
      const gone = kept.state !== "done";
      for (const item of kept.items) {
        if (!isKeptFileView(item) || item.kind !== "file") continue;
        out.push({
          key: `run:${run.id}:${item.n}`,
          source: "run",
          name: item.name,
          path: item.path,
          kind: "run",
          show: isKeptPicture(item) ? "image" : "other",
          size: item.size,
          gone,
          at: run.endedAt ?? run.createdAt,
          planId: plan.id,
          planTitle: plan.title,
          taskId: t.id,
          taskTitle: t.title,
          workerSessionId: t.worker.sessionId,
          workerName: t.worker.name,
          here: true,
          itemId: null,
          versions: 1,
          runId: run.id,
          runTitle: run.title,
          n: item.n,
        });
      }
    }
  }
  return out;
}

/** Everything the plans' workers delivered as files, and their runs kept */
export async function libraryList(): Promise<LibraryResponse> {
  const plans = coordStore(getDb()).list();
  const runs = getFlag("runs");
  const items: LibraryItem[] = [];
  for (const plan of plans) {
    const byId = new Map(plan.tasks.map((t) => [t.id, t]));
    items.push(...(await Promise.all(deliveredOf(plan, (id) => byId.get(id)))));
    if (runs) items.push(...runOutputsOf(plan));
  }
  items.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
  const used = new Set(items.map((i) => i.planId));
  const listed: LibraryPlan[] = plans
    .filter((p) => used.has(p.id))
    .map((p) => ({
      id: p.id,
      title: p.title,
      sessionId: p.sessionId,
      state: p.state,
    }));
  return { items, plans: listed, runs };
}
