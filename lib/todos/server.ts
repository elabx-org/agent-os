/**
 * Labs' To-dos: what the routes do with the store beyond the rules.
 * Server only.
 */

import { getDb, queries, type Session } from "@/lib/db";
import { machineById } from "@/lib/link/store";
import { getProject } from "@/lib/projects";
import { cleanName } from "./rules";
import { HERE, type TodoActor, type TodoRefusal } from "./types";

/**
 * The project and machine a to-do names, checked against what is here: a
 * machine must be linked and approved; a project on this server must
 * exist (its name is taken from it). A linked machine's project is kept by
 * the name given, and its id only from the owner's page
 */
export function checkWhere(
  fields: {
    projectId?: string | null;
    projectName?: string | null;
    machine?: string | null;
  },
  actor: TodoActor
): { ok: true } | { ok: false; refusal: TodoRefusal } {
  const machine = fields.machine;
  if (machine && machine !== HERE) {
    const row = machineById(machine);
    if (!row || row.status !== "approved")
      return {
        ok: false,
        refusal: {
          status: 400,
          code: "machine",
          error: "There's no such linked machine.",
        },
      };
    if (actor.kind === "agent" && fields.projectId !== undefined)
      fields.projectId = null;
    return { ok: true };
  }
  if (fields.projectId) {
    const project = getProject(fields.projectId);
    if (!project || project.is_uncategorized)
      return {
        ok: false,
        refusal: {
          status: 400,
          code: "project",
          error: "There's no such project on this server.",
        },
      };
    fields.projectName = cleanName(project.name);
  }
  return { ok: true };
}

/** A chat on this server, by id */
export function hubSession(id: string): Session | null {
  return (queries.getSession(getDb()).get(id) as Session | undefined) ?? null;
}

/** Where a to-do may be started: this server, or a machine that allows agents */
export function startTarget(target: unknown): string | null {
  if (target === HERE) return HERE;
  if (typeof target !== "string" || !/^m_[0-9a-f]{12}$/.test(target))
    return null;
  const row = machineById(target);
  return row && row.status === "approved" && row.agents ? target : null;
}
