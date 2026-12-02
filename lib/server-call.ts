/**
 * How this server marks its own calls to its own API (the jobs runner,
 * lib/jobs/runner.ts localApi, removing a job's session): a per-boot
 * secret on globalThis, never on disk, in a log or down the link. It
 * lets a route that is otherwise the user's alone take this server's own
 * call, which no session can make. Server only.
 */

import { randomBytes, timingSafeEqual } from "crypto";

export const SERVER_CALL_HEADER = "x-agentos-server-call";

// server.ts and the Next route bundles are separate module graphs in one
// process: the secret lives on globalThis so both see the same one
const shared = globalThis as typeof globalThis & {
  __agentosServerCall?: string;
};

export function serverCallProof(): string {
  shared.__agentosServerCall ??= randomBytes(32).toString("base64url");
  return shared.__agentosServerCall;
}

/** The request is this server's own call (it carries this boot's secret) */
export function isServerCall(request: Request): boolean {
  const value = request.headers.get(SERVER_CALL_HEADER);
  if (!value) return false;
  const given = Buffer.from(value);
  const expected = Buffer.from(serverCallProof());
  return given.length === expected.length && timingSafeEqual(given, expected);
}
