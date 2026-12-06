/**
 * Phone approval's lost-phone reset (reset.ts): its notices and the loop
 * that completes it. Every notice goes through the ordinary phone
 * notifications (lib/push) with its words in the title only, so "Title
 * only" changes nothing about it and nothing else leaves this server. Its
 * switch, "A phone approval reset starts or ends" in Settings,
 * Notifications, is on unless the owner turned it off. Each is sent at most
 * once (claimed in the database first). Server only.
 */

import { getDb } from "../db";
import { tickersDisabled } from "../flags";
import { readPushConfig } from "../push/config";
import { sendPush, TITLE_ONLY_BODY, type SendReport } from "../push/send";
import { phoneApprovalOn } from "./gate";
import {
  claimResetNotice,
  completeDueReset,
  spanWords,
  type ResetNotice,
} from "./reset";

/** How often the loop looks: one indexed row read */
export const RESET_TICK_MS = 30_000;

/** The words of each notice, all in its title */
export function resetNoticeTitle(stage: ResetNotice, leftMs: number): string {
  const left = spanWords(leftMs);
  switch (stage) {
    case "start":
      return `AgentOS: a phone approval reset was started. It completes in ${left}. Cancel it if this wasn't you.`;
    case "half":
    case "hour":
      return `AgentOS: a phone approval reset completes in ${left}. Cancel it if this wasn't you.`;
    case "done":
      return "AgentOS: phone approval was reset. Ask-first is off and every phone was removed.";
  }
}

function switchOn(): boolean {
  try {
    return readPushConfig().events.approvalReset !== false;
  } catch {
    return false;
  }
}

export interface SentResetNotice {
  stage: ResetNotice;
  title: string;
  /** Null: its switch is off, so it was claimed but not sent */
  report: SendReport | null;
}

/**
 * One pass: completes a reset whose time has come, then sends every notice
 * owed. Nothing at all while Labs' phoneApproval is off
 */
export async function resetTick(
  now = Date.now(),
  db = getDb()
): Promise<SentResetNotice[]> {
  if (!phoneApprovalOn()) return [];
  const done = completeDueReset(db, now);
  if (done)
    console.log(
      "[owner-approval] Phone approval was reset: ask-first is off and every phone was removed"
    );
  const sent: SentResetNotice[] = [];
  // At most one of each stage can be owed
  for (let i = 0; i < 4; i++) {
    const claimed = claimResetNotice(db, now);
    if (!claimed) break;
    const title = resetNoticeTitle(claimed.stage, claimed.leftMs);
    let report: SendReport | null = null;
    if (switchOn()) {
      try {
        report = await sendPush({
          kind: "approvalReset",
          title,
          body: TITLE_ONLY_BODY,
          // About the owner's own safety: a snooze has no say
          alwaysTell: true,
        });
      } catch (error) {
        console.error("[owner-approval] reset notice", error);
        report = {};
      }
    }
    sent.push({ stage: claimed.stage, title, report });
  }
  return sent;
}

// server.ts and the Next route bundles are separate module graphs in one
// process: one loop for both
const shared = globalThis as typeof globalThis & {
  __agentosResetLoop?: ReturnType<typeof setInterval>;
};

/**
 * Started once from lib/tickers.ts: a pass soon after start (a server down
 * across the deadline completes it then) and every RESET_TICK_MS
 */
export function startResetLoop(): void {
  if (tickersDisabled() || shared.__agentosResetLoop) return;
  const run = () => {
    resetTick().catch((error) =>
      console.error("[owner-approval] reset tick", error)
    );
  };
  setTimeout(run, 5_000).unref();
  shared.__agentosResetLoop = setInterval(run, RESET_TICK_MS);
  shared.__agentosResetLoop.unref();
}

/** A pass now, after a start, so its first notice needn't wait for the loop */
export function resetTickSoon(): void {
  void resetTick().catch((error) =>
    console.error("[owner-approval] reset tick", error)
  );
}
