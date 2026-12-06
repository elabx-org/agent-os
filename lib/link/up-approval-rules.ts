/**
 * What a linked Mac's AgentOS itself may send up for phone approval (the
 * Mac as a second approver, lib/owner-approval/mac-link.ts): the "system"
 * kind, only to /api/link/inbox/approval/*, small bodies, and only the
 * key id in a query. The routes check the per-boot proof, learn the
 * machine from the tunnel, and tie every call to that machine's own key.
 * Not behind the copies switch: approving has nothing to do with copies.
 */

import type { UpRule } from "./up";

/** A challenge id */
const ID = "[0-9a-f]{32}";
const KiB = 1024;
const MS = 30_000;

const approval = (rest: string) =>
  new RegExp(`^\\/api\\/link\\/inbox\\/approval\\/${rest}$`);

export const APPROVAL_INBOX = "/api/link/inbox/approval/";

/**
 * The link word: a hub that names it has this inbox; a Mac that names it
 * relays to it. Each side degrades with a plain message without it
 */
export const CAP_APPROVE = "approve1";

export const APPROVAL_UP_RULES: UpRule[] = [
  {
    kind: "system",
    method: "GET",
    path: approval("state"),
    relay: false,
    query: ["key"],
    maxBody: 0,
    headMs: MS,
  },
  {
    kind: "system",
    method: "POST",
    path: approval("enrol"),
    relay: false,
    maxBody: 4 * KiB,
    headMs: MS,
  },
  {
    kind: "system",
    method: "GET",
    path: approval("challenges"),
    relay: false,
    query: ["key"],
    maxBody: 0,
    headMs: MS,
  },
  {
    kind: "system",
    method: "GET",
    path: approval(`challenges\\/${ID}`),
    relay: false,
    query: ["key"],
    maxBody: 0,
    headMs: MS,
  },
  {
    kind: "system",
    method: "POST",
    path: approval(`challenges\\/${ID}\\/(?:sign|deny)`),
    relay: false,
    maxBody: 4 * KiB,
    headMs: MS,
  },
];
