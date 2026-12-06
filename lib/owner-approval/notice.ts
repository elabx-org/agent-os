/**
 * Phone approval: one notice to the owner's phone when a change starts
 * waiting for it, through the ordinary phone notifications (lib/push). It
 * says only that something waits: never what, whatever "Title only" says,
 * so nothing about the change leaves this server. A tap opens the iOS
 * app's Approve sheet for it (agentos://approve?id=<id>). At most one per
 * NOTICE_GAP_MS, and only with "An owner change needs my approval" on in
 * Settings, Notifications. Server only.
 */

import { readPushConfig } from "../push/config";
import { sendPush, TITLE_ONLY_BODY, type SendReport } from "../push/send";
import { isChallengeId } from "./store";

export const NOTICE_TITLE = "AgentOS needs your approval";

/** The fewest milliseconds between two notices */
export const NOTICE_GAP_MS = 5_000;

// server.ts and the Next route bundles are separate module graphs in one
// process: the last notice's time lives on globalThis so both see it
const shared = globalThis as typeof globalThis & {
  __agentosApprovalNoticeAt?: number;
};

/** The link the notice opens: the iOS app's Approve sheet for `id` */
export const approveLink = (id: string) => `agentos://approve?id=${id}`;

/**
 * Tells the owner's phone a change waits for it. Null when nothing was
 * sent: not a challenge id, the switch off, or another notice under
 * NOTICE_GAP_MS ago
 */
export async function noticeChallenge(
  id: string,
  now = Date.now()
): Promise<SendReport | null> {
  if (!isChallengeId(id)) return null;
  const last = shared.__agentosApprovalNoticeAt;
  if (last !== undefined && now - last < NOTICE_GAP_MS && now >= last)
    return null;
  let on: boolean;
  try {
    on = readPushConfig().events.approval !== false;
  } catch {
    return null;
  }
  if (!on) return null;
  shared.__agentosApprovalNoticeAt = now;
  return sendPush({
    kind: "approval",
    title: NOTICE_TITLE,
    body: TITLE_ONLY_BODY,
    appUrl: approveLink(id),
    approvalId: id,
    // Asked for by the owner just now: a session's snooze has no say
    alwaysTell: true,
  });
}

/** Tests only: forget the last notice */
export function resetNoticeGap(): void {
  delete shared.__agentosApprovalNoticeAt;
}
