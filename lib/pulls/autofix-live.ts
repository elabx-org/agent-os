/**
 * Auto-fix's real world (lib/pulls/autofix.ts takes it as deps): the
 * flags, this server's "act by themselves" switch, the chat's terminal and
 * screen, the send queue, one read of a failing check, and the owner's
 * notices. Loaded by the PR poller only when it runs. Server only.
 */

import { readClaudeState } from "../claude-state";
import { commandsHere } from "../commands/switch";
import { getDb, queries, type Session } from "../db";
import { getFlags } from "../flags";
import { isMachineMode } from "../link/machine";
import { recordNotification, setDelivered } from "../push/history";
import { isWatching, readPushConfig } from "../push/config";
import { sendPush, type PushMessage } from "../push/send";
import { cancelItem } from "../queue/store";
import { sendOrQueue } from "../queue/dispatcher";
import { isRunning } from "../session-launch";
import { readiness } from "../session-ready";
import {
  autofixPass,
  type AutofixDeps,
  type AutofixReport,
  type PolledPull,
} from "./autofix";
import { autofixStore } from "./autofix-store";
import { memory } from "./cache";
import { pullCheck } from "./server";
import { slugKey } from "./types";

/** Records the notice; pushes it unless asked not to or the chat is on screen */
export function tellOwner(
  notice: { title: string; body: string },
  sessionId: string,
  push: boolean
): void {
  const msg: PushMessage = {
    kind: "finished",
    title: notice.title,
    body: notice.body,
    sessionId,
  };
  // About the pull request, not the chat's own turn: the chat isn't marked unread
  const entry = recordNotification({ ...msg, aboutRun: true });
  if (!push || process.env.AGENTOS_DISABLE_PUSH === "1") return;
  const config = readPushConfig();
  if (!config.ntfy.enabled && !config.apns.enabled) return;
  if (isWatching(sessionId)) return;
  void sendPush(msg)
    .then((report) => setDelivered(entry.id, report))
    .catch((error) => console.error("[autofix] notify:", error));
}

export function liveAutofixDeps(): AutofixDeps {
  const db = getDb();
  return {
    store: autofixStore(db),
    now: Date.now,
    on: () => {
      const flags = getFlags();
      return flags.pullRequests && flags.prPoller && !isMachineMode();
    },
    allowed: commandsHere,
    getSession: (id) =>
      (queries.getSession(db).get(id) as Session | undefined) ?? null,
    running: isRunning,
    ready: readiness,
    liveMode: (session) =>
      (session.agent_type || "claude") === "claude"
        ? readClaudeState(session.id).mode
        : null,
    checkDetail: async (slug, number, name) => {
      // The pull request read again, so the check is the new head's
      memory().views.delete(`${slugKey(slug)}#${number}`);
      const r = await pullCheck(slug, number, name);
      return r.state === "ok"
        ? { title: r.title, summary: r.summary, tail: r.tail }
        : null;
    },
    send: async (session, text) => {
      const r = await sendOrQueue(session, { text, sendNow: true }, "system");
      if (r.sent) return "sent";
      // Queued because the chat wasn't ready after all: taken back, unless
      // the queue already took it (then it goes, as any queued message)
      return cancelItem(session.id, r.item.id) ? "not_ready" : "sent";
    },
    tell: tellOwner,
  };
}

/** The PR poller's hook: one auto-fix pass over what it read */
export function runAutofix(
  seen: readonly PolledPull[]
): Promise<AutofixReport> {
  return autofixPass(seen, liveAutofixDeps());
}
