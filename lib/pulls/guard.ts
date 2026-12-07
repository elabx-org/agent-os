/**
 * Who may read pull requests: the owner's page on the hub, only while the
 * Labs flag is on. Everything else is refused before any gh or git call.
 * Server only.
 */

import { NextResponse } from "next/server";
import { isAgentOrigin } from "../agent-origin";
import { authConfig } from "../auth";
import { getFlag } from "../flags";
import { fromMachine } from "../link/from-machine";
import { isMachineMode } from "../link/machine";
import {
  LINK_MACHINE_HEADER,
  LINK_PROOF_HEADER,
  LINK_RELAY_HEADER,
} from "../link/protocol";
import { isUserPageRequest, requireUser } from "../user-proof";
import { resetPulls } from "./cache";

export const NO_STORE = { "Cache-Control": "no-store" };

/** A refusal to send back, or null when the owner's page may go on */
export function pullsGuard(request: Request): NextResponse | null {
  if (!getFlag("pullRequests")) {
    resetPulls();
    return NextResponse.json(
      { error: "not_found" },
      { status: 404, headers: NO_STORE }
    );
  }
  if (isMachineMode()) {
    return NextResponse.json(
      { error: "not_found" },
      { status: 404, headers: NO_STORE }
    );
  }
  if (fromMachine(request) || isAgentOrigin(request)) {
    return NextResponse.json(
      { error: "user_only" },
      { status: 403, headers: NO_STORE }
    );
  }
  if (!isUserPageRequest(request)) {
    return NextResponse.json(
      { error: "user_only", reason: "no_proof" },
      { status: 403, headers: NO_STORE }
    );
  }
  return null;
}

/**
 * Every other method on approve, merge and the sheet: with the flag off (or
 * on a linked machine) the route isn't there, so 404 as for any path; with
 * it on, 405. Does nothing else
 */
export function pullsOnly(allowed: "GET" | "POST") {
  return function otherMethod(): NextResponse {
    if (!getFlag("pullRequests") || isMachineMode()) {
      return NextResponse.json(
        { error: "not_found" },
        { status: 404, headers: NO_STORE }
      );
    }
    return NextResponse.json(
      { error: "Not allowed" },
      { status: 405, headers: { ...NO_STORE, Allow: allowed } }
    );
  };
}

/** The answer when a route throws: nothing about why goes to the page */
export function pullsFailed(error: unknown): NextResponse {
  console.error("[pulls]", error);
  return NextResponse.json(
    { error: "Could not read pull requests" },
    { status: 500, headers: NO_STORE }
  );
}

export function pullsJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/** The largest body an approve or merge takes */
export const WRITE_BODY_MAX = 4096;

// Any of these means the call came over the link (proof, machine, relay,
// own, setup, local), never straight from the owner's page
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

/**
 * Refuses a machine, a coding agent, or anything that came over the link.
 * The confirm sheet (a read: a same-origin GET carries no Origin, so it
 * can't take requireUser) adds this to pullsGuard; the writes take it
 * inside ownerProof
 */
export function notOverLink(request: Request): NextResponse | null {
  if (fromMachine(request) || isAgentOrigin(request) || overLink(request)) {
    return NextResponse.json(
      { error: "user_only" },
      { status: 403, headers: NO_STORE }
    );
  }
  return null;
}

/**
 * The stricter proof the writes need: not a
 * machine, not a coding agent, nothing that came over the link, and the
 * owner's page with its per-boot proof (requireUser: same origin, a
 * matching Origin, the cookie). Null when it is the owner's page.
 */
export function ownerProof(request: Request): NextResponse | null {
  const viaLink = notOverLink(request);
  if (viaLink) return viaLink;
  const proof = requireUser(request);
  if (!proof.ok) {
    return NextResponse.json(
      { error: "user_only", reason: proof.reason },
      { status: 403, headers: NO_STORE }
    );
  }
  return null;
}

/**
 * Approve and merge need AgentOS's own sign-in set up on this server
 * (auth.json or the OIDC_* settings): then requireUser also asks for the
 * owner's sign-in cookie, which a coding agent doesn't have
 */
export function writeSignIn(): boolean {
  try {
    return !!authConfig();
  } catch {
    return false;
  }
}

/**
 * Who may approve or merge: only the owner's page on the hub, with the
 * owner's proof, by POST with JSON. Everything else is refused before any
 * gh or git call, in this order.
 */
export function pullsWriteGuard(
  request: Request,
  {
    signIn = true,
    max = WRITE_BODY_MAX,
  }: {
    /** false: the owner's sign-in isn't asked for (turning auto-fix off) */
    signIn?: boolean;
    /** The largest body taken, in bytes (a reply's text is longer) */
    max?: number;
  } = {}
): NextResponse | null {
  if (!getFlag("pullRequests")) {
    resetPulls();
    return NextResponse.json(
      { error: "not_found" },
      { status: 404, headers: NO_STORE }
    );
  }
  if (isMachineMode()) {
    return NextResponse.json(
      { error: "not_found" },
      { status: 404, headers: NO_STORE }
    );
  }
  const notOwner = ownerProof(request);
  if (notOwner) return notOwner;
  // Without AgentOS's own sign-in, the per-boot proof is all there is, and
  // a coding agent on this server can send the same headers a page does
  // (lib/user-proof.ts). A write to GitHub needs the owner signed in, which
  // stops an agent that only calls AgentOS's routes. It is not isolation: an
  // agent running as this server's user can read the server's own files and
  // can already run gh itself
  if (signIn && !writeSignIn()) {
    return NextResponse.json(
      { error: "user_only", reason: "sign_in_needed" },
      { status: 403, headers: NO_STORE }
    );
  }
  const type = (request.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "application/json") {
    return NextResponse.json(
      { error: "Send JSON" },
      { status: 415, headers: NO_STORE }
    );
  }
  const length = request.headers.get("content-length");
  if (length !== null && !(Number(length) <= max)) {
    return NextResponse.json(
      { error: "Too large" },
      { status: 413, headers: NO_STORE }
    );
  }
  return null;
}
