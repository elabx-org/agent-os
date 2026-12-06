/**
 * Phone approval, slice 1: ownerApproved(handler) wraps a route whose
 * request can be a Tier A action (actions.ts). With Labs' phoneApproval
 * on and the mode on, such a request is not acted on: it gets HTTP 428
 * {error: "approval_needed", id, words, expiresAt, summary} and a challenge
 * waits for the owner's iPhone to sign it. The caller then repeats the
 * same request with `x-agentos-approval: <id>`; only an approved challenge
 * made for exactly that request (method, path with query, body, kind and
 * parameters) lets it through, once.
 *
 * Flag off, mode off, a read, a request that isn't Tier A, or one that
 * could never pass the owner's guard (an agent's, another site's, not
 * signed in): the handler runs exactly as before. Server only.
 */

import { hasAgentMarkers } from "../agent-actions";
import { getDb } from "../db";
import { deviceLabel } from "../devices";
import { getFlag } from "../flags";
import { requireUserPage } from "../user-proof";
import {
  deriveAction,
  matchTierARoute,
  renderAction,
  type TierAAction,
} from "./actions";
import { PATH_MAX } from "./canonical";
import { actionContext } from "./context";
import { noticeChallenge } from "./notice";
import {
  createChallenge,
  getMode,
  spendChallenge,
  usableKeys,
  type SpendFailure,
} from "./store";

export const APPROVAL_HEADER = "x-agentos-approval";

/** The largest body that can be held for the phone */
export const APPROVAL_BODY_MAX = 1024 * 1024;

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

// The key whose approval each request spent, for the route to record
const spentBy = new WeakMap<Request, string | null>();

/** The enrolled key that approved this request, or null */
export const approvedByKey = (request: Request): string | null =>
  spentBy.get(request) ?? null;

/**
 * The dev-only seam for scripts/approval-test-sign.mjs: a software key
 * marked as a test key may be enrolled only with AGENTOS_APPROVAL_TEST_KEY=1
 * in the server's environment (never on by default, in production too)
 */
export const testKeysAllowed = () =>
  process.env.AGENTOS_APPROVAL_TEST_KEY === "1";

const NO_STORE = { "Cache-Control": "no-store" };

const json = (body: unknown, status: number) =>
  Response.json(body, { status, headers: NO_STORE });

/** Labs' phoneApproval; any failure to read it counts as off */
export function phoneApprovalOn(): boolean {
  try {
    return getFlag("phoneApproval");
  } catch {
    return false;
  }
}

/** The 404 every new route gives while the flag is off */
export function approvalsOff(): Response | null {
  return phoneApprovalOn() ? null : json({ error: "not_found" }, 404);
}

export interface ApprovalNeeded {
  error: "approval_needed";
  id: string;
  words: [string, string];
  expiresAt: number;
  kind: string;
  summary: string;
}

export interface OwnerApprovedOptions<R extends Request> {
  /**
   * The action, for a route outside actions.ts's table (the approval
   * routes themselves, and the ones that must read the server first:
   * raise.ts); null: not Tier A this time
   */
  action?: (
    request: R,
    body: unknown
  ) => TierAAction | null | Promise<TierAAction | null>;
  /** Whether this one needs the phone; default: the mode is on */
  needed?: () => boolean;
}

async function rawBodyOf(
  request: Request
): Promise<string | null | "too_large"> {
  if (!request.body) return null;
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > APPROVAL_BODY_MAX)
    return "too_large";
  const text = await request.clone().text();
  if (Buffer.byteLength(text, "utf8") > APPROVAL_BODY_MAX) return "too_large";
  return text;
}

function parsed(text: string | null): unknown {
  if (text === null || !text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const SPEND_WORDS: Record<SpendFailure, string> = {
  not_found: "That approval isn't known here",
  not_approved: "That approval hasn't been given, or was already used",
  expired: "That approval ran out of time",
  mismatch: "That approval was for a different change",
  revoked_key: "The iPhone that approved it was removed",
};

/**
 * Wraps a route handler (any request type, any context argument) so a
 * Tier A request waits for the owner's phone while phone approval is on
 */
export function ownerApproved<R extends Request, A extends unknown[], T>(
  handler: (request: R, ...rest: A) => Promise<T> | T,
  options: OwnerApprovedOptions<R> = {}
): (request: R, ...rest: A) => Promise<T | Response> {
  return async (request: R, ...rest: A) => {
    const method = (request.method || "GET").toUpperCase();
    if (!phoneApprovalOn() || READS.has(method))
      return handler(request, ...rest);
    // An agent's request, another site's, or one not signed in: no route
    // grants it the owner's changes (each needs requireUser, which asks
    // for all of this and more), so it goes on to be refused as before
    if (hasAgentMarkers(request) || !requireUserPage(request).ok)
      return handler(request, ...rest);
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return handler(request, ...rest);
    }
    const route = options.action ? null : matchTierARoute(method, url.pathname);
    if (!options.action && !route) return handler(request, ...rest);

    const db = getDb();
    let needed: boolean;
    try {
      needed = options.needed ? options.needed() : getMode(db) === "on";
    } catch (error) {
      // Can't tell: refuse rather than act unchecked
      console.error("[owner-approval]", error);
      return json({ error: "Couldn't check phone approval" }, 503);
    }
    if (!needed) return handler(request, ...rest);

    const raw = await rawBodyOf(request);
    if (raw === "too_large")
      return json({ error: "Too large to approve on your iPhone" }, 413);
    const path = url.pathname + url.search;
    if (path.length > PATH_MAX)
      return json({ error: "Too long to approve on your iPhone" }, 414);
    const body = parsed(raw);
    let action: TierAAction | null;
    try {
      action = options.action
        ? await options.action(request, body)
        : deriveAction(
            method,
            path,
            body,
            actionContext(route?.snapshot ?? null)
          );
    } catch {
      action = null;
    }
    if (!action) return handler(request, ...rest);

    const now = Date.now();
    const given = request.headers.get(APPROVAL_HEADER);
    if (given) {
      const spent = spendChallenge(db, {
        id: given.trim(),
        method,
        path,
        rawBody: raw,
        action,
        now,
      });
      if (!spent.ok)
        return json(
          {
            error: "approval_invalid",
            reason: spent.reason,
            message: SPEND_WORDS[spent.reason],
          },
          403
        );
      spentBy.set(request, spent.keyId);
      return handler(request, ...rest);
    }

    // No bypass: with nothing to sign it, nothing goes through
    if (usableKeys(db).length === 0)
      return json(
        {
          error: "approval_unavailable",
          message:
            "No phone or Mac can approve this. If your phone is lost, start a reset in Settings, Phone approval",
        },
        423
      );
    const made = createChallenge(db, {
      action,
      method,
      path,
      rawBody: raw,
      asker: {
        deviceLabel: deviceLabel(
          request.headers.get("user-agent") ?? undefined
        ),
        deviceId: null,
      },
      now,
    });
    if (made === "too_many")
      return json(
        {
          error: "too_many_approvals",
          message:
            "Too many changes are waiting for your iPhone. Answer or cancel them first",
        },
        429
      );
    // The owner's phone hears of it (ntfy or Apple, as Settings has them)
    void noticeChallenge(made.challenge.id, now).catch((error) =>
      console.error("[owner-approval] notice", error)
    );
    const answer: ApprovalNeeded = {
      error: "approval_needed",
      id: made.challenge.id,
      words: made.words,
      expiresAt: made.challenge.expiresAt,
      kind: made.challenge.kind,
      summary: renderAction(action),
    };
    return json(answer, 428);
  };
}
