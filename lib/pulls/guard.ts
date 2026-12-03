/**
 * Who may read pull requests: the owner's page on the hub, only while the
 * Labs flag is on. Everything else is refused before any gh or git call.
 * Server only.
 */

import { NextResponse } from "next/server";
import { isAgentOrigin } from "../agent-origin";
import { getFlag } from "../flags";
import { fromMachine } from "../link/from-machine";
import { isMachineMode } from "../link/machine";
import { isUserPageRequest } from "../user-proof";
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
