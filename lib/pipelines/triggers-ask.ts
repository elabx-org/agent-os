/**
 * Phone approval for pipeline triggers (app/api/pipelines/[file]/triggers):
 * turning a trigger on, changing one that is on, or raising the runs an
 * hour asks the owner's phone (pipeline.trigger) while ask-first is on;
 * turning one off, removing it or lowering the cap never does. Read from
 * the server at the time, as lib/owner-approval/raise.ts does. Server only.
 */

import { serverTimeZone } from "../automations/rules";
import { getDb } from "../db";
import { triggerAction, type TierAAction } from "../owner-approval/actions";
import { cleanPerHour, cleanTriggerSpec, triggerText } from "./triggers";
import { knownDefaultBranch, triggersOn, triggerWords } from "./triggers-hub";
import { perHourOf } from "./triggers-store";

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

function projectName(id: string): string {
  try {
    const row = getDb()
      .prepare("SELECT name FROM projects WHERE id = ?")
      .get(id) as { name?: unknown } | undefined;
    return typeof row?.name === "string" && row.name.trim() ? row.name : id;
  } catch {
    return id;
  }
}

/** What the phone is asked, or null when this change hands out nothing */
export function triggerAsk(
  request: Request,
  body: unknown
): TierAAction | null {
  if (!triggersOn() || !isObj(body)) return null;
  const m = /^\/api\/pipelines\/([^/]+)\/triggers$/.exec(
    new URL(request.url).pathname
  );
  const project = body.project;
  if (!m || typeof project !== "string" || !project) return null;
  let file: string;
  try {
    file = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  const ask = (what: string) => triggerAction(file, projectName(project), what);
  const textOf = (raw: unknown): string | null => {
    const got = cleanTriggerSpec(raw, serverTimeZone());
    return got.ok ? triggerText(got.spec, knownDefaultBranch(project)) : null;
  };
  const method = request.method.toUpperCase();
  if (method === "POST") {
    if (body.on === false) return null;
    const what = textOf(body.trigger);
    return what ? ask(what) : null;
  }
  if (method !== "PATCH") return null;
  if ("perHour" in body) {
    const n = cleanPerHour(body.perHour);
    // Raising it hands out more runs; lowering it never asks
    if (n === null || n <= perHourOf(project, file)) return null;
    return ask(`up to ${n} runs an hour`);
  }
  if (body.on === false) return null;
  const was = typeof body.id === "string" ? triggerWords(body.id) : null;
  if (!was) return null;
  const changed = body.trigger !== undefined ? textOf(body.trigger) : null;
  if (body.trigger !== undefined && !changed) return null;
  if (body.on === true || (was.on && changed)) return ask(changed ?? was.text);
  return null;
}
