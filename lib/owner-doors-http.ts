/**
 * The routes' side of "Owner-only terminal and files" (lib/owner-doors.ts):
 * a wrapper for a route handler. Flag off: the handler runs as before,
 * nothing read or checked. Flag on: the owner's proof (requireUser for a
 * change; for a read, what requireUser asks for except the Origin a
 * same-origin GET doesn't carry), or, where the route says which paths it
 * touches, a chat naming its own session with every path inside that
 * session's folders. Anyone else: 403 {error: "user_only", reason}, which
 * the page's fetchAsUser already knows (a stale cookie is re-proved once).
 * Server only.
 */

import { NextResponse } from "next/server";
import { agentActorSessionId } from "./agent-actions";
import { ownerReadRefusal } from "./attention/http";
import { getDb } from "./db";
import { allInside, ownerDoorsOn, sessionScope } from "./owner-doors";
import { requireUser } from "./user-proof";

const READS = new Set(["GET", "HEAD"]);

export type DoorRefusal =
  | "agent_origin"
  | "cross_site"
  | "no_proof"
  | "no_session"
  /** A chat's call reaching outside its own folders */
  | "outside_chat_folder";

export type DoorVerdict =
  | { ok: true; by: "off" | "owner" | "chat" }
  | { ok: false; reason: DoorRefusal };

/** The paths a call touches, or null when no chat may make it at all */
export type DoorPaths = (string | null | undefined)[] | null;

/** The owner's proof for this method: a change needs Origin and all */
export function ownerProofRefusal(request: Request): DoorRefusal | null {
  const method = (request.method || "GET").toUpperCase();
  if (READS.has(method)) return ownerReadRefusal(request);
  const proof = requireUser(request);
  return proof.ok ? null : proof.reason;
}

/**
 * Whether a call may go on. `paths`: what it reads or writes (null: owner
 * only). A chat's paths must all be inside its own session's folders.
 */
export function doorCheck(
  request: Request,
  paths: DoorPaths,
  on: boolean = ownerDoorsOn()
): DoorVerdict {
  if (!on) return { ok: true, by: "off" };
  const refusal = ownerProofRefusal(request);
  if (!refusal) return { ok: true, by: "owner" };
  if (paths === null) return { ok: false, reason: refusal };
  let roots: string[] = [];
  try {
    const db = getDb();
    const session = agentActorSessionId(request, db);
    if (!session) return { ok: false, reason: refusal };
    roots = sessionScope(db, session);
  } catch {
    return { ok: false, reason: refusal };
  }
  const given = paths.filter(
    (p): p is string => typeof p === "string" && p.length > 0
  );
  // A path left out is refused, not taken as "nowhere"
  if (given.length !== paths.length) {
    return { ok: false, reason: "outside_chat_folder" };
  }
  return allInside(given, roots)
    ? { ok: true, by: "chat" }
    : { ok: false, reason: "outside_chat_folder" };
}

export function doorRefused(reason: DoorRefusal): NextResponse {
  return NextResponse.json(
    { error: "user_only", reason },
    { status: 403, headers: { "Cache-Control": "no-store" } }
  );
}

type PathsOf<R, A extends unknown[]> = (
  request: R,
  ...rest: A
) => DoorPaths | Promise<DoorPaths>;

/**
 * Wraps a route handler: owner-only under the flag, or (with `pathsOf`) a
 * chat inside its own folders too. With the flag off it adds nothing
 */
export function ownerDoor<R extends Request, A extends unknown[], T>(
  handler: (request: R, ...rest: A) => Promise<T> | T,
  pathsOf?: PathsOf<R, A>
): (request: R, ...rest: A) => Promise<T | Response> {
  return async (request: R, ...rest: A) => {
    if (!ownerDoorsOn()) return handler(request, ...rest);
    let paths: DoorPaths = null;
    if (pathsOf && ownerProofRefusal(request)) {
      try {
        paths = await pathsOf(request, ...rest);
      } catch {
        paths = [null];
      }
    }
    const verdict = doorCheck(request, paths, true);
    return verdict.ok ? handler(request, ...rest) : doorRefused(verdict.reason);
  };
}

// --- Where a route's paths are ---

/** Query parameters, each a path (a missing one counts as missing) */
export const queryPaths =
  (...names: string[]) =>
  (request: Request): DoorPaths => {
    const params = new URL(request.url).searchParams;
    return names.map((name) => params.get(name));
  };

/** The JSON body, read from a copy so the handler still gets it */
export async function bodyOf(
  request: Request
): Promise<Record<string, unknown>> {
  const body = (await request.clone().json()) as unknown;
  return body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** Body fields, each a path */
export const bodyPaths =
  (...names: string[]) =>
  async (request: Request): Promise<DoorPaths> => {
    const body = await bodyOf(request);
    return names.map((name) => str(body[name]));
  };

/**
 * A repository folder and the files named in it (git routes): `path`, and
 * `file`/`files` joined to it, from the query (GET) or the body
 */
export async function repoPaths(request: Request): Promise<DoorPaths> {
  const method = (request.method || "GET").toUpperCase();
  let repo: string | null;
  let files: unknown[] = [];
  if (READS.has(method)) {
    const params = new URL(request.url).searchParams;
    repo = params.get("path");
    const file = params.get("file");
    if (file) files = [file];
  } else {
    const body = await bodyOf(request);
    repo = str(body.path);
    if (body.file !== undefined) files.push(body.file);
    if (Array.isArray(body.files)) files.push(...body.files);
  }
  if (!repo) return [null];
  const base = repo;
  return [
    base,
    ...files.map((f) =>
      typeof f === "string" && f ? `${base.replace(/\/+$/, "")}/${f}` : null
    ),
  ];
}
