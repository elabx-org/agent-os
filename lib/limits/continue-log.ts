/**
 * The chat's own record of its usage limit card (Labs' limitCard): the
 * switch turned on or off, "continue" not sent and why. Kept in the
 * notification history (lib/push/history.ts) under the chat, as a quiet
 * line: no phone notice, no unread mark. The limit itself and the sent
 * "continue" are recorded by lib/limits/watch.ts as "limited" and "resumed".
 */

import { getDb, queries, type Project, type Session } from "../db";
import { recordNotification } from "../push/history";

/** The chat as notifications name it: "project · chat", or the chat */
export function limitWhere(session: Session): string {
  const db = getDb();
  const project = session.project_id
    ? (queries.getProject(db).get(session.project_id) as Project | undefined)
    : undefined;
  return project && !project.is_uncategorized
    ? `${project.name} · ${session.name}`
    : session.name;
}

export type ContinueLogHead =
  | "Will continue"
  | "Continue off"
  | "Not continued";

/** Records one line; never throws (the record never fails what it notes) */
export function logContinue(
  sessionId: string,
  head: ContinueLogHead,
  body: string
): void {
  try {
    const session = queries.getSession(getDb()).get(sessionId) as
      | Session
      | undefined;
    if (!session) return;
    recordNotification({
      kind: "limitNote",
      title: `${head} · ${limitWhere(session)}`,
      body,
      sessionId,
      aboutRun: true,
    });
  } catch (error) {
    console.error("[limits] continue log:", error);
  }
}
