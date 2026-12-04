/**
 * Labs' goals' real world (lib/goals/runner.ts takes it as deps): the
 * chat's terminal, screen and transcript, the usage window, the send
 * queue and the owner's notices. Loaded by the server loop. Server only.
 */

import fs from "fs";
import { readClaudeState } from "@/lib/claude-state";
import { readTranscriptTail } from "@/lib/claude-transcript";
import { getClaudeUsage } from "@/lib/claude-usage";
import { getDb, queries, type Session } from "@/lib/db";
import { cancelItem } from "@/lib/queue/store";
import { sendOrQueue } from "@/lib/queue/dispatcher";
import { isRunning } from "@/lib/session-launch";
import { readiness } from "@/lib/session-ready";
import { locateTranscript } from "@/lib/transcript-locate";
import { tellOwner } from "@/lib/automations/server";
import type { GoalDeps } from "./runner";
import type { GoalTranscript } from "./rules";
import { goalStore } from "./store";

/** Enough of the transcript's end to hold a long turn's tool output */
const TAIL_BYTES = 4 * 1024 * 1024;

/** The newest message to the chat, and its last words after it */
export async function goalTranscript(
  session: Session
): Promise<GoalTranscript | null> {
  const found = await locateTranscript(session);
  if (!found?.file || !fs.existsSync(found.file)) return null;
  const { items } = readTranscriptTail(found.file, found.cwd, TAIL_BYTES);
  let reply: string | null = null;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === "assistant") {
      if (reply === null && item.text.trim()) reply = item.text;
      continue;
    }
    if (item.kind === "user") {
      const at = Date.parse(item.ts);
      return {
        lastUser: { text: item.text, at: Number.isFinite(at) ? at : 0 },
        reply,
      };
    }
    // Compacted since: what was said before is a summary now
    if (item.kind === "summary") return { lastUser: null, reply };
  }
  return { lastUser: null, reply };
}

/** The five-hour window's percent; null when unread, stale or missing */
export async function usageNow(): Promise<number | null> {
  // Test seam, set only by the test rig (which has no Claude account)
  const fake = process.env.AGENTOS_FAKE_USAGE_PCT;
  if (fake !== undefined) {
    const n = Number(fake);
    return Number.isFinite(n) ? n : null;
  }
  const result = await getClaudeUsage();
  if (!("data" in result)) return null;
  if (result.data.stale || result.data.signIn) return null;
  const used = result.data.five_hour?.utilization;
  return typeof used === "number" && Number.isFinite(used) ? used : null;
}

export function liveGoalDeps(): GoalDeps {
  const db = getDb();
  return {
    store: goalStore(db),
    now: Date.now,
    getSession: (id) =>
      (queries.getSession(db).get(id) as Session | undefined) ?? null,
    running: isRunning,
    ready: readiness,
    liveMode: (session) =>
      (session.agent_type || "claude") === "claude"
        ? readClaudeState(session.id).mode
        : null,
    transcript: goalTranscript,
    usage: usageNow,
    send: async (session, text) => {
      const r = await sendOrQueue(session, { text, sendNow: true }, "system");
      if (r.sent) return "sent";
      // Queued because the chat wasn't ready, or a message waits ahead of
      // it: taken back, unless the queue already took it
      return cancelItem(session.id, r.item.id) ? "not_ready" : "sent";
    },
    tell: (notice, sessionId, push) => tellOwner(notice, sessionId, push),
  };
}
