/**
 * Who may call the phone approval routes (app/api/approvals/*). Never a
 * chat (any agent marker), a linked machine or anything over the link.
 * Server only.
 */

import type { IncomingMessage } from "node:http";
import { NextResponse } from "next/server";
import { hasAgentMarkers } from "../agent-actions";
import { ownerReadRefusal } from "../attention/http";
import { authConfig, currentSession } from "../auth";
import { deviceLabel } from "../devices";
import { notOverLink } from "../pulls/guard";
import { requireUser } from "../user-proof";
import type { SignFailure } from "./store";

export const NO_STORE = { "Cache-Control": "no-store" };

export const answer = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

function notAgent(request: Request): NextResponse | null {
  if (hasAgentMarkers(request))
    return answer({ error: "user_only", reason: "agent_origin" }, 403);
  return notOverLink(request);
}

/** Changes: the owner's page with its proof (requireUser) */
export function ownerWrite(request: Request): NextResponse | null {
  const refused = notAgent(request);
  if (refused) return refused;
  const proof = requireUser(request);
  return proof.ok
    ? null
    : answer({ error: "user_only", reason: proof.reason }, 403);
}

/** Reads: the owner's own page, signed in when sign-in is set up */
export function ownerRead(request: Request): NextResponse | null {
  const refused = notAgent(request);
  if (refused) return refused;
  const reason = ownerReadRefusal(request);
  return reason ? answer({ error: "user_only", reason }, 403) : null;
}

/**
 * The phone reading and signing a challenge: no agent marker, nothing over
 * the link, and signed in when sign-in is set up. No proof cookie (the
 * app's own calls don't load the proof page): the signature is the proof
 */
export function phoneCaller(request: Request): NextResponse | null {
  const refused = notAgent(request);
  if (refused) return refused;
  if (!authConfig()) return null;
  const headers = request.headers;
  // currentSession takes Node's request but only reads these two headers
  const session = currentSession({
    headers: {
      cookie: headers.get("cookie") ?? "",
      "user-agent": headers.get("user-agent") ?? undefined,
    },
  } as IncomingMessage);
  return session
    ? null
    : answer({ error: "user_only", reason: "no_session" }, 403);
}

/** The asking device's label, for the log */
export const askerOf = (request: Request) =>
  deviceLabel(request.headers.get("user-agent") ?? undefined);

/** A small JSON body, or null when it isn't one */
export async function smallJson(
  request: Request,
  max = 4096
): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  let text: string;
  try {
    text = await request.text();
  } catch {
    return null;
  }
  if (Buffer.byteLength(text, "utf8") > max) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The status of each refused signature, the iPhone's and the Mac's alike */
export const SIGN_FAILURE_STATUS: Record<SignFailure, number> = {
  not_found: 404,
  not_pending: 409,
  expired: 410,
  unknown_key: 403,
  revoked_key: 403,
  malformed_signature: 400,
  malformed_key: 500,
  wrong_curve: 500,
  wrong_domain: 500,
  malformed_challenge: 500,
  bad_signature: 403,
  already_used: 409,
};
