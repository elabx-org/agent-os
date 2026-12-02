/**
 * For routes only the user may call (not a session, a hook or the MCP
 * tools): null when the request carries the user's proof
 * (lib/user-proof.ts), else the 403 the page already knows how to show
 * (user_only; lib/client/user-fetch.ts retries a stale cookie once).
 */

import { NextResponse } from "next/server";
import { requireUser } from "./user-proof";

export function ownerOnly(request: Request): NextResponse | null {
  const proof = requireUser(request);
  return proof.ok
    ? null
    : NextResponse.json(
        { error: "user_only", reason: proof.reason },
        { status: 403 }
      );
}
