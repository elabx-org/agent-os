/**
 * What lib/owner-approval/actions.ts needs from the server to tell a raise
 * from a lowering, read just before the route changes it, and the names
 * the owner knows things by. Every read is cheap (a cached flag read, one
 * small file, one indexed row) and any that fails is left out. Server only.
 */

import { getDb, type Session } from "../db";
import { getFlags } from "../flags";
import { jobMode } from "../jobs/settings";
import { effectiveMode } from "../permission-mode";
import { readPushConfig } from "../push/config";
import type { ActionContext, NameKind, PushBefore, Snapshot } from "./actions";

const NAME_SQL: Record<NameKind, string> = {
  machine: "SELECT name AS name FROM machines WHERE id = ?",
  session: "SELECT name AS name FROM sessions WHERE id = ?",
  project: "SELECT name AS name FROM projects WHERE id = ?",
  todo: "SELECT title AS name FROM todos WHERE id = ?",
  account: "SELECT label AS name FROM ai_accounts WHERE id = ?",
};

function nameOf(what: NameKind, id: string): string | null {
  try {
    const row = getDb().prepare(NAME_SQL[what]).get(id) as
      | { name: unknown }
      | undefined;
    return typeof row?.name === "string" ? row.name : null;
  } catch {
    return null;
  }
}

function sessionModeBefore(id: string): string | null {
  try {
    const session = getDb()
      .prepare("SELECT * FROM sessions WHERE id = ?")
      .get(id) as Session | undefined;
    return session ? effectiveMode(session) : null;
  } catch {
    return null;
  }
}

function pushBefore(): PushBefore | null {
  try {
    const c = readPushConfig();
    // Never the token or the key: only what a change is compared with
    return {
      publicUrl: c.publicUrl,
      ntfy: {
        enabled: c.ntfy.enabled,
        server: c.ntfy.server,
        topic: c.ntfy.topic,
      },
      apns: {
        enabled: c.apns.enabled,
        teamId: c.apns.teamId,
        keyId: c.apns.keyId,
        bundleId: c.apns.bundleId,
      },
    };
  } catch {
    return null;
  }
}

/** The context for one request, with the snapshot its route needs */
export function actionContext(snapshot: Snapshot | null): ActionContext {
  const ctx: ActionContext = { name: nameOf };
  try {
    if (snapshot === "flags") ctx.flagsBefore = getFlags();
    if (snapshot === "jobMode") ctx.jobModeBefore = jobMode();
    if (snapshot === "push") ctx.pushBefore = pushBefore();
    if (snapshot === "sessionMode") ctx.sessionModeBefore = sessionModeBefore;
  } catch {
    // Left out: any "on" then counts
  }
  return ctx;
}
