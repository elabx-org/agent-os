/**
 * What the /api/attention routes share: the flag, the owner's guard, and
 * reading a body with its size checked before it is parsed. Server only.
 */

import type { IncomingMessage } from "node:http";
import { NextResponse } from "next/server";
import { authConfig, currentSession } from "../auth";
import { getFlag } from "../flags";
import { hasAgentMarkers } from "../agent-actions";
import { isUserPageRequest } from "../user-proof";
import { ownerOnly } from "../owner-only";
import { isMarkId, isMarkMachine } from "./types";

export const json = (body: unknown, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });

export const bad = (error: string, status = 400) => json({ error }, status);

/** 404 {error:"off"} while the new look is off on this server */
export function offResponse(): NextResponse | null {
  let on = false;
  try {
    on = getFlag("newLook");
  } catch {
    on = false;
  }
  return on ? null : json({ error: "off" }, 404);
}

/**
 * Why a read is refused, or null: what requireUser checks except the Origin
 * (a same-origin GET carries none). The proof cookie alone is not enough
 * when sign-in is set up: a process on this machine can get that cookie,
 * so the owner must also be signed in, as every change already needs
 */
export function ownerReadRefusal(
  request: Request
): "agent_origin" | "no_proof" | "no_session" | null {
  if (!isUserPageRequest(request))
    return hasAgentMarkers(request) ? "agent_origin" : "no_proof";
  if (!authConfig()) return null;
  const headers = request.headers;
  // currentSession takes Node's request but only reads these two headers
  const session = currentSession({
    headers: {
      cookie: headers.get("cookie") ?? "",
      "user-agent": headers.get("user-agent") ?? undefined,
    },
  } as IncomingMessage);
  return session ? null : "no_session";
}

/** Reads: the owner's own page, signed in when sign-in is set up */
export function readGuard(request: Request): NextResponse | null {
  const reason = ownerReadRefusal(request);
  return reason ? json({ error: "user_only", reason }, 403) : null;
}

/** Changes: the owner's proof, Origin and all */
export const writeGuard = (request: Request) => ownerOnly(request);

/**
 * The body as JSON, refused at `max` bytes before parsing: a response
 * when it can't be used
 */
export async function readJson(
  request: Request,
  max: number
): Promise<{ body: Record<string, unknown> } | { refused: NextResponse }> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max)
    return { refused: bad("Too large", 413) };
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { refused: bad("Couldn't read the request") };
  }
  if (Buffer.byteLength(text, "utf8") > max)
    return { refused: bad("Too large", 413) };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { refused: bad("Expected JSON") };
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { refused: bad("Expected an object") };
  return { body: body as Record<string, unknown> };
}

/** machine and id from a body or query, or an error */
export function sessionKey(
  machine: unknown,
  id: unknown
): { machine: string; id: string } | { error: string } {
  // Left out: this server's own session
  machine ??= "";
  if (!isMarkMachine(machine)) return { error: "Bad machine" };
  if (!isMarkId(id)) return { error: "Bad session id" };
  return { machine, id };
}
