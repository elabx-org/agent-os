/**
 * Labs' Automations, a run's chat finishing: the session watch's edges
 * (lib/session-watch.ts) end the run whose chat it is, keep the start of
 * its last reply as the run's summary and tell the owner by the
 * automation's choice (lib/automations/runner.ts finishChat). A sweep on
 * each tick catches a chat that went quiet or away while no edge was seen
 * (a restart). Only chats on this server: a linked machine's chat isn't
 * watched here. Server only.
 */

import { getDb } from "@/lib/db";
import { lastReply } from "@/lib/push/watcher";
import { latest, type WatchEdge } from "@/lib/session-watch";
import { chatEnd, finishChat } from "./runner";
import { liveRunnerDeps } from "./server";
import { automationStore } from "./store";
import { HERE } from "./types";

/** Older than this and still working with no status known: let it be */
const SWEEP_AFTER_MS = 60_000;

function tmuxNameOf(sessionId: string): string | null {
  const row = getDb()
    .prepare(`SELECT tmux_name FROM sessions WHERE id = ?`)
    .get(sessionId) as { tmux_name: string } | undefined;
  return row?.tmux_name ?? null;
}

async function replyOf(tmuxName: string | null): Promise<string | null> {
  if (!tmuxName) return null;
  try {
    return await lastReply(tmuxName);
  } catch {
    return null;
  }
}

/** One edge: the run whose chat this is ends, when the edge is its end */
export async function onRunChatEdge(edge: WatchEdge): Promise<void> {
  const end = chatEnd(edge);
  if (!end) return;
  const store = automationStore(getDb());
  if (!store.workingRunOf(edge.sessionId)) return;
  const reply = await replyOf(edge.tmuxName);
  finishChat(edge.sessionId, end, reply, liveRunnerDeps());
}

/**
 * Runs here whose chat is quiet (idle), dead or deleted, with no edge
 * seen: ended now. Waiting is left alone: it may be a prompt for the owner
 */
export async function sweepRunChats(now = Date.now()): Promise<number> {
  const store = automationStore(getDb());
  let ended = 0;
  for (const run of store.workingRuns()) {
    if (run.target !== HERE || !run.sessionId) continue;
    if (now - run.startedAt < SWEEP_AFTER_MS) continue;
    const tmux = tmuxNameOf(run.sessionId);
    const status = latest(run.sessionId)?.status ?? null;
    const end =
      !tmux || status === "dead" ? "gone" : status === "idle" ? "done" : null;
    if (!end) continue;
    const reply = await replyOf(tmux);
    if (finishChat(run.sessionId, end, reply, liveRunnerDeps())) ended++;
  }
  return ended;
}
