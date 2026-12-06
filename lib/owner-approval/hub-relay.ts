/**
 * On a linked Mac: the AgentOS Mac app's phone approval calls for the hub
 * (app/api/approvals/hub/*), carried up the link to the hub's approval
 * inbox (app/api/link/inbox/approval/*). The signature is the proof, made
 * in the Mac app's Secure Enclave after presence; this only carries it.
 *
 * Only a caller on this machine (a loopback name on this server's port,
 * never a request that came down the link) with the owner's page proof
 * (ownerRead for reads, ownerWrite for changes, as the Mac app's other
 * owner calls), never a chat. Every body is rebuilt from checked fields;
 * the hub ties every call to this machine's own key. Server only.
 */

import { NextResponse } from "next/server";
import { isLoopbackName } from "../edge-trust";
import {
  approvalToHub,
  hubHasCap,
  hubMemo,
  hubUp,
  isMachineMode,
  UpUnavailable,
} from "../link/machine";
import { UP_LOCAL_ERRORS } from "../link/up";
import { CAP_APPROVE } from "../link/up-approval-rules";
import { answer, ownerRead, ownerWrite } from "./http";
import { isChallengeId, isKeyId } from "./store";

const INBOX = "/api/link/inbox/approval";

/** A loopback name on this server's own port (not the hub's name) */
function isLocalHost(request: Request): boolean {
  const port = process.env.PORT || "3011";
  const host = request.headers.get("host") ?? "";
  return isLoopbackName(host) && host.endsWith(`:${port}`);
}

const local = (code: keyof typeof UP_LOCAL_ERRORS) =>
  answer(
    { error: UP_LOCAL_ERRORS[code].error, code },
    UP_LOCAL_ERRORS[code].status
  );

/** Who may use the relay; null when this caller may */
export function relayGuard(request: Request, change: boolean): Response | null {
  if (!isMachineMode()) return answer({ error: "not_linked" }, 404);
  if (!isLocalHost(request)) return local("local_only");
  return change ? ownerWrite(request) : ownerRead(request);
}

/** The hub can't be asked about approval: why, as an answer */
function notReady(): Response | null {
  if (!hubUp().linked) return local("not_linked");
  if (!hubHasCap(CAP_APPROVE))
    return answer(
      {
        error:
          "The server's AgentOS needs to update before this Mac can approve for it.",
        code: "hub_too_old",
      },
      409
    );
  return null;
}

/** One call up the link, its answer passed back as JSON */
export async function relay(
  method: "GET" | "POST",
  path: string,
  body: Record<string, unknown> | null
): Promise<Response> {
  const not = notReady();
  if (not) return not;
  const bytes = body ? Buffer.from(JSON.stringify(body)) : null;
  try {
    const up = await approvalToHub({
      method,
      path: INBOX + path,
      headers: bytes
        ? {
            "content-type": "application/json",
            "content-length": String(bytes.length),
          }
        : {},
      body: bytes,
    });
    let parsed: unknown = {};
    try {
      parsed = JSON.parse(up.body.toString("utf8"));
    } catch {
      parsed = {};
    }
    return NextResponse.json(parsed, {
      status: up.status,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof UpUnavailable) return local(error.code);
    return local("link_dropped");
  }
}

/** ?key=<key id>, checked, or "" */
export function keyQuery(request: Request): string {
  const key = new URL(request.url).searchParams.get("key");
  return key && isKeyId(key) ? `?key=${key}` : "";
}

export const isRelayChallengeId = isChallengeId;

/**
 * GET /api/approvals/hub/state: which server this Mac approves for and
 * where its key stands there. Not linked: { mode: "local" }
 */
export async function relayState(request: Request): Promise<Response> {
  if (!isMachineMode()) return answer({ mode: "local" });
  const refused = relayGuard(request, false);
  if (refused) return refused;
  const up = hubUp();
  const hubName = up.hubName || hubMemo().hubName || null;
  const base = { mode: "hub", hubName, connected: up.linked };
  if (!up.linked) return answer({ ...base, supported: false, on: false });
  if (!hubHasCap(CAP_APPROVE))
    return answer({ ...base, supported: false, on: false });
  const res = await relay("GET", "/state" + keyQuery(request), null);
  if (res.status === 404)
    return answer({ ...base, supported: true, on: false });
  if (res.status !== 200) return res;
  const state = (await res.json()) as Record<string, unknown>;
  return answer({ ...state, ...base, supported: true, on: true });
}
