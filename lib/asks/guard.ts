/**
 * Labs' Research: who may call /api/asks (lib/asks/rules.ts
 * askCallerRefusal decides). The owner's page alone: reading needs the
 * page's proof (as /api/runs does), a change the owner's proof
 * (lib/owner-only.ts's requireUser). A chat, a linked machine or anything
 * over the link is refused; flag off or on a linked machine is 404.
 * Server only.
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
import { askCallerRefusal, type AskRefusal } from "./rules";

export const NO_STORE = { "Cache-Control": "no-store" };

export function askJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export const refusalJson = (r: AskRefusal) =>
  askJson({ error: r.error, code: r.code }, r.status);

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
export function askGuard(
  request: Request,
  need: "read" | "write"
): NextResponse | null {
  const proof = need === "write" ? requireUser(request) : null;
  const refusal = askCallerRefusal(
    {
      flagOn: getFlag("research"),
      machineMode: isMachineMode(),
      machine: overLink(request) || !!fromMachine(request),
      agent: isAgentOrigin(request),
      owner: !!proof?.ok,
      ownerRead: need === "read" && isUserPageRequest(request),
    },
    need
  );
  if (!refusal) return null;
  if (refusal.code === "not_found") return askJson({ error: "not_found" }, 404);
  if (refusal.code === "user_only")
    return askJson(
      {
        error: "user_only",
        reason: proof && !proof.ok ? proof.reason : "no_proof",
      },
      403
    );
  return refusalJson(refusal);
}

/** The answer when a route throws: nothing about why goes to the caller */
export function failed(error: unknown): NextResponse {
  console.error("[asks]", error);
  return askJson({ error: "Something went wrong with research" }, 500);
}
