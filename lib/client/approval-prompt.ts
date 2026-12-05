/**
 * Phone approval on the page: when an owner route answers 428
 * {error: "approval_needed"} (lib/owner-approval/gate.ts), fetchAsUser asks
 * here; ApprovalHost (mounted once, in Providers) shows "Confirm on your
 * iPhone" and answers with the challenge id once the phone approved it,
 * or null (cancelled, denied, ran out of time).
 */

import { proxy } from "valtio";

/** The header a repeated request carries (APPROVAL_HEADER in gate.ts) */
export const APPROVAL_HEADER = "x-agentos-approval";

export interface ApprovalAsk {
  error: "approval_needed";
  id: string;
  words: [string, string];
  expiresAt: number;
  kind: string;
  summary: string;
}

export const approvalStore = proxy<{ ask: ApprovalAsk | null }>({
  ask: null,
});

let resolveAsk: ((id: string | null) => void) | null = null;
let hosts = 0;

/** ApprovalHost says it is on the page (or gone) */
export function approvalHostMounted(on: boolean): void {
  hosts += on ? 1 : -1;
}

export function isApprovalAsk(value: unknown): value is ApprovalAsk {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    v.error === "approval_needed" &&
    typeof v.id === "string" &&
    /^[0-9a-f]{32}$/.test(v.id) &&
    Array.isArray(v.words) &&
    v.words.length === 2 &&
    v.words.every((w) => typeof w === "string") &&
    typeof v.expiresAt === "number" &&
    typeof v.summary === "string"
  );
}

/** Shows the sheet; resolves with the approved id, or null */
export function askPhone(ask: ApprovalAsk): Promise<string | null> {
  if (hosts <= 0) return Promise.resolve(null);
  resolveAsk?.(null);
  approvalStore.ask = ask;
  return new Promise((resolve) => (resolveAsk = resolve));
}

/** The sheet's answer */
export function finishAsk(id: string | null): void {
  const resolve = resolveAsk;
  resolveAsk = null;
  approvalStore.ask = null;
  resolve?.(id);
}

/**
 * A 428 approval_needed answer: the sheet, then the same request again
 * with the approval's id. Anything else, or cancelled: `res` as it was.
 * In a browser only (the sheet needs a page)
 */
export async function approveOnPhone(
  res: Response,
  input: string,
  init?: RequestInit
): Promise<Response> {
  if (res.status !== 428 || typeof document === "undefined") return res;
  const ask: unknown = await res
    .clone()
    .json()
    .catch(() => null);
  if (!isApprovalAsk(ask)) return res;
  const id = await askPhone(ask);
  if (!id) return res;
  const headers = new Headers(init?.headers);
  headers.set(APPROVAL_HEADER, id);
  return fetch(input, { ...init, headers });
}
