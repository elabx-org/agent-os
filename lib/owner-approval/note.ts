/**
 * Phone approval, slice 0, log only: notes each owner-only request that
 * will need the owner's phone (a Tier A action, actions.ts) with what the
 * existing guard decided. Nothing is refused, delayed or changed here, and
 * with Labs' phoneApprovalLog off nothing is recorded at all.
 *
 * requireUser (lib/user-proof.ts), which every owner guard passes through,
 * calls noteOwnerProof. A route whose kind needs no body is recorded there
 * and then. One whose body the route reads after the guard is read from a
 * capped clone, off the request's path. One whose body the route parsed
 * before the guard calls noteOwnerAction itself with that body.
 *
 * Never throws and never awaits on the request's path. Server only.
 */

import { getDb } from "../db";
import { deviceLabel } from "../devices";
import { getFlag } from "../flags";
import {
  deriveAction,
  matchTierARoute,
  renderAction,
  type TierAAction,
} from "./actions";
import { actionContext } from "./context";
import { recordApproval } from "./log";

/** The largest body read from a clone */
const CLONE_MAX = 64 * 1024;

type Seen = { ok: boolean };

// What requireUser decided for each request, and which were recorded. Weak:
// gone with the request. On globalThis: a route and the guard it calls may
// load separate copies of this module (as lib/flags.ts's cache)
const shared = globalThis as typeof globalThis & {
  __agentosApprovalSeen?: WeakMap<Request, Seen>;
  __agentosApprovalNoted?: WeakSet<Request>;
};
const seen = (shared.__agentosApprovalSeen ??= new WeakMap());
const noted = (shared.__agentosApprovalNoted ??= new WeakSet());

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

function logOn(): boolean {
  try {
    return getFlag("phoneApprovalLog");
  } catch {
    return false;
  }
}

function record(request: Request, action: TierAAction, outcome: Seen): void {
  if (noted.has(request)) return;
  noted.add(request);
  recordApproval(getDb(), {
    at: Date.now(),
    kind: action.kind,
    summary: renderAction(action),
    device: deviceLabel(request.headers.get("user-agent") ?? undefined),
    outcome: outcome.ok ? "allowed" : "refused",
  });
}

function warn(error: unknown): void {
  try {
    console.error("[owner-approval]", error);
  } catch {
    // Nothing more to do
  }
}

/** At most `max` bytes of a stream as text, or null past that */
async function readCapped(
  stream: ReadableStream<Uint8Array>,
  max: number
): Promise<string | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** A clone is read only for a small JSON body nobody has read yet */
function cloneable(request: Request): boolean {
  if (request.bodyUsed || !request.body) return false;
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!type.includes("application/json")) return false;
  const length = request.headers.get("content-length");
  return length === null || Number(length) <= CLONE_MAX;
}

/**
 * requireUser's hook: remembers what it decided for this request, and
 * records it now when the kind needs no body or a clone of the body can
 * be read safely. Returns at once
 */
export function noteOwnerProof(request: Request, ok: boolean): void {
  try {
    const method = (request.method || "GET").toUpperCase();
    if (READS.has(method)) return;
    const outcome = { ok };
    seen.set(request, outcome);
    const url = new URL(request.url);
    const route = matchTierARoute(method, url.pathname);
    if (!route || noted.has(request) || !logOn()) return;
    const target = url.pathname + url.search;
    if (!route.body) {
      const action = deriveAction(
        method,
        target,
        null,
        actionContext(route.snapshot)
      );
      if (action) record(request, action, outcome);
      return;
    }
    // Parsed before the guard: the route calls noteOwnerAction
    if (!cloneable(request)) return;
    // Read now, before the route changes it
    const ctx = actionContext(route.snapshot);
    const copy = request.clone();
    if (!copy.body) return;
    void readCapped(copy.body, CLONE_MAX)
      .then((text) => {
        if (text === null) return;
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          return;
        }
        const action = deriveAction(method, target, body, ctx);
        if (action) record(request, action, outcome);
      })
      .catch(warn);
  } catch (error) {
    warn(error);
  }
}

/**
 * For a route that parsed its body before its owner guard (or that knows
 * the action itself: `action`, called only with the flag on): records it with what requireUser decided for
 * this request. Does nothing for a request that never reached requireUser,
 * one already recorded, or with the flag off. Never throws
 */
export function noteOwnerAction(
  request: Request,
  parsedBodyOrNull: unknown,
  options: { action?: () => TierAAction | null } = {}
): void {
  try {
    const outcome = seen.get(request);
    if (!outcome || noted.has(request) || !logOn()) return;
    let action = options.action ? options.action() : null;
    if (!action) {
      const method = (request.method || "GET").toUpperCase();
      const url = new URL(request.url);
      const route = matchTierARoute(method, url.pathname);
      if (!route) return;
      action = deriveAction(
        method,
        url.pathname + url.search,
        parsedBodyOrNull,
        actionContext(route.snapshot)
      );
    }
    if (action) record(request, action, outcome);
  } catch (error) {
    warn(error);
  }
}
