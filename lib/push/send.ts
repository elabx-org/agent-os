import { hasApnsKey, readPushConfig, writePushConfig } from "./config";
import { sendNtfy } from "./ntfy";
import { sendApns } from "./apns";
import { snoozeHold } from "../attention/events";

export interface PushMessage {
  kind:
    | "needsYou"
    | "finished"
    | "agentNeedsYou"
    | "agentFinished"
    | "limited"
    | "resumed"
    | "settled"
    // A session on a linked machine started or messaged one here
    | "fromMachine"
    // An owner change waits for the owner's iPhone (lib/owner-approval/notice.ts)
    | "approval"
    // A lost-phone reset of phone approval (lib/owner-approval/reset-notice.ts)
    | "approvalReset"
    // The usage limit card's record in a chat's history (Labs' limitCard):
    // recorded only, never sent (lib/limits/continue-log.ts)
    | "limitNote"
    | "test";
  title: string;
  body: string;
  sessionId?: string;
  /** A background agent's id (`claude agents`) */
  agentId?: string;
  /** Opens the session in the iOS app */
  appUrl?: string;
  /** Opens the session in a browser */
  webUrl?: string;
  /** The linked machine the session runs on; unset for this one */
  machineId?: string;
  /** A safety notice a snooze never quiets (Full access switched on) */
  alwaysTell?: boolean;
  /** The phone approval challenge it is about (opens it in the iOS app) */
  approvalId?: string;
}

/** Kinds that want an answer, so they ring louder */
export function isUrgent(kind: PushMessage["kind"]): boolean {
  return (
    kind === "needsYou" ||
    kind === "agentNeedsYou" ||
    kind === "approval" ||
    kind === "approvalReset"
  );
}

export interface SendReport {
  ntfy?: string;
  apns?: string;
  /** "held": the session is snoozed, nothing went out */
  snoozed?: string;
}

/** What a title-only notification says in place of the session's words */
export const TITLE_ONLY_BODY = "Open AgentOS to read it";

/**
 * What leaves this server for ntfy or Apple. With "Title only" on, the
 * body (a session's question or reply) stays here: a fixed line instead
 */
export function outgoing(
  message: PushMessage,
  titleOnly: boolean
): PushMessage {
  return titleOnly ? { ...message, body: TITLE_ONLY_BODY } : message;
}

/** Sends to every configured channel; reports what happened per channel */
export async function sendPush(input: PushMessage): Promise<SendReport> {
  // A snoozed session stays quiet; a prompt always breaks through
  if (snoozeHold(input)) return { snoozed: "held" };
  const config = readPushConfig();
  if (input.sessionId) {
    input.appUrl ??= `agentos://session/${input.sessionId}`;
    if (config.publicUrl) {
      input.webUrl ??= `${config.publicUrl.replace(/\/+$/, "")}/?session=${input.sessionId}`;
    }
  } else if (input.agentId && config.publicUrl) {
    input.webUrl ??= config.publicUrl;
  }
  const message = outgoing(input, config.titleOnly);
  const report: SendReport = {};

  if (config.ntfy.enabled && config.ntfy.topic) {
    try {
      await sendNtfy(config.ntfy, message);
      report.ntfy = "sent";
    } catch (error) {
      report.ntfy = error instanceof Error ? error.message : "failed";
    }
  }

  const { apns } = config;
  if (apns.enabled && apns.teamId && apns.keyId && hasApnsKey()) {
    if (!config.devices.length) {
      report.apns = "no devices registered: open the iOS app once";
    } else {
      const results: string[] = [];
      let changed = false;
      for (const device of [...config.devices]) {
        try {
          const r = await sendApns(apns, device, message);
          if (r.result === "sent" && device.sandbox !== r.sandbox) {
            device.sandbox = r.sandbox;
            changed = true;
          }
          if (r.result === "gone") {
            config.devices = config.devices.filter((d) => d !== device);
            changed = true;
          }
          results.push(
            r.result === "sent" ? "sent" : `${r.result} (${r.reason})`
          );
        } catch (error) {
          results.push(error instanceof Error ? error.message : "failed");
        }
      }
      if (changed) writePushConfig(config);
      report.apns = results.join(", ");
    }
  }
  return report;
}
