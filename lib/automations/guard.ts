/**
 * Labs' Automations and goals: who may call /api/automations and
 * /api/goals (lib/automations/rules.ts callerRefusal decides). The owner's
 * page alone, reading included: a chat (x-agentos-origin: agent), a linked
 * machine or anything over the link is refused; flag off or on a linked
 * machine is 404. Server only.
 */

import { NextResponse } from "next/server";
import { isAgentOrigin } from "@/lib/agent-origin";
import { getFlag } from "@/lib/flags";
import { fromMachine } from "@/lib/link/from-machine";
import { isMachineMode } from "@/lib/link/machine";
import {
  LINK_MACHINE_HEADER,
  LINK_PROOF_HEADER,
  LINK_RELAY_HEADER,
} from "@/lib/link/protocol";
import { isUserPageRequest, requireUser } from "@/lib/user-proof";
import { callerRefusal } from "./rules";
import { BODY_MAX, type AutoRefusal } from "./types";

export const NO_STORE = { "Cache-Control": "no-store" };

export function autoJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export function refusalJson(refusal: AutoRefusal): NextResponse {
  return autoJson({ error: refusal.error, code: refusal.code }, refusal.status);
}

const LINK_HEADERS = [
  LINK_PROOF_HEADER,
  LINK_MACHINE_HEADER,
  LINK_RELAY_HEADER,
];
const overLink = (request: Request) =>
  LINK_HEADERS.some((h) => request.headers.has(h)) ||
  [...request.headers.keys()].some((k) =>
    k.toLowerCase().startsWith("x-agentos-link-")
  );

/** The refusal to send back, or null when the owner's page may go on */
export function ownerGuard(
  request: Request,
  need: "read" | "write"
): NextResponse | null {
  const proof = need === "write" ? requireUser(request) : null;
  const refusal = callerRefusal(
    {
      flagOn: getFlag("automations"),
      machineMode: isMachineMode(),
      overLink: overLink(request),
      fromMachine: !!fromMachine(request),
      agent: isAgentOrigin(request),
      owner: !!proof?.ok,
      ownerRead: need === "read" && isUserPageRequest(request),
    },
    need
  );
  if (!refusal) return null;
  if (refusal.code === "not_found")
    return autoJson({ error: "not_found" }, 404);
  if (refusal.code === "user_only")
    return autoJson(
      {
        error: "user_only",
        reason: proof && !proof.ok ? proof.reason : "no_proof",
      },
      403
    );
  return refusalJson(refusal);
}

/** A write's JSON body, or the refusal: JSON only, at most BODY_MAX */
export async function jsonBody(
  request: Request
): Promise<{ body: unknown } | { refuse: NextResponse }> {
  const type = (request.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "application/json")
    return { refuse: autoJson({ error: "Send JSON" }, 415) };
  const length = request.headers.get("content-length");
  if (length !== null && !(Number(length) <= BODY_MAX))
    return { refuse: autoJson({ error: "Too large", code: "too_long" }, 413) };
  const text = await request.text();
  if (text.length > BODY_MAX)
    return { refuse: autoJson({ error: "Too large", code: "too_long" }, 413) };
  try {
    return { body: text ? JSON.parse(text) : {} };
  } catch {
    return { refuse: autoJson({ error: "Send JSON" }, 400) };
  }
}

/** The answer when a route throws: nothing about why goes to the caller */
export function failed(error: unknown, what: string): NextResponse {
  console.error(`[${what}]`, error);
  return autoJson({ error: `Something went wrong with ${what}` }, 500);
}

export const isAutomationId = (id: string) => /^auto_[0-9a-f]{12}$/.test(id);
export const isGoalId = (id: string) => /^goal_[0-9a-f]{12}$/.test(id);
