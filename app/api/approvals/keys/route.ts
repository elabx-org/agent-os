import { getDb } from "@/lib/db";
import type { TierAAction } from "@/lib/owner-approval/actions";
import {
  approvalsOff,
  approvedByKey,
  ownerApproved,
  testKeysAllowed,
} from "@/lib/owner-approval/gate";
import {
  answer,
  askerOf,
  ownerRead,
  ownerWrite,
  smallJson,
} from "@/lib/owner-approval/http";
import { machineById } from "@/lib/link/store";
import { macRequests } from "@/lib/owner-approval/mac-link";
import {
  addKey,
  cleanDeviceName,
  cleanPlatform,
  getMode,
  listKeys,
  rawPoint,
  usableKeys,
  type ApprovalMode,
  type OwnerKey,
} from "@/lib/owner-approval/store";

export const dynamic = "force-dynamic";

/** A linked Mac asking to approve (lib/owner-approval/mac-link.ts) */
export interface MacRequestView {
  machineId: string;
  /** The machine's name in Settings, Machines */
  machineName: string;
  deviceName: string;
  keyId: string;
  createdAt: number;
  expiresAt: number;
}

export interface ApprovalKeysView {
  keys: OwnerKey[];
  /** Linked Macs asking to approve, waiting for Add or Dismiss */
  requests: MacRequestView[];
  mode: ApprovalMode;
  /** AGENTOS_APPROVAL_TEST_KEY=1 on this server */
  testKeys: boolean;
}

// GET /api/approvals/keys - the owner's enrolled iPhone and Mac keys (public keys
// only: nothing secret), the mode, and whether test keys may be enrolled.
// The owner's own page. 404 with Labs' phoneApproval off
export async function GET(request: Request) {
  const off = approvalsOff();
  if (off) return off;
  const refused = ownerRead(request);
  if (refused) return refused;
  try {
    const db = getDb();
    const view: ApprovalKeysView = {
      keys: listKeys(db),
      requests: macRequests(db, Date.now()).map((r) => ({
        machineId: r.machineId,
        machineName: machineById(r.machineId)?.name || r.deviceName,
        deviceName: r.deviceName,
        keyId: r.keyId,
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
      })),
      mode: getMode(db),
      testKeys: testKeysAllowed(),
    };
    return answer(view);
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't read the keys" }, 500);
  }
}

function enrolAction(_request: Request, body: unknown): TierAAction | null {
  const fields =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  return {
    kind: "approval.enrol",
    params: {
      device: cleanDeviceName(
        fields.deviceName,
        cleanPlatform(fields.platform)
      ),
    },
  };
}

// POST /api/approvals/keys { publicKey, deviceName, platform?, test? } -
// enrols an iPhone key, or the AgentOS Mac app's (platform "mac"; anything
// else is an iPhone): publicKey is base64 of the P-256 key as
// SecKeyCopyExternalRepresentation gives it (65 bytes, X9.63 uncompressed;
// base64 SPKI DER is accepted too). With the mode off (the first key, or
// any while off) the owner's ordinary proof is enough, and the log and
// Settings say so; with the mode on it needs the phone. Never a chat
async function enrol(request: Request) {
  const off = approvalsOff();
  if (off) return off;
  const refused = ownerWrite(request);
  if (refused) return refused;
  const body = await smallJson(request);
  if (!body) return answer({ error: "Send { publicKey, deviceName }" }, 400);
  const point = rawPoint(body.publicKey);
  if (typeof point === "string")
    return answer(
      {
        error:
          point === "wrong_curve"
            ? "That isn't a P-256 key"
            : "That isn't a public key",
        reason: point,
      },
      400
    );
  const test = body.test === true;
  if (test && !testKeysAllowed())
    return answer({ error: "Test keys are off on this server" }, 403);
  try {
    const db = getDb();
    const approvedBy = approvedByKey(request);
    // Mode on: only an approved request reaches here (ownerApproved)
    if (getMode(db) === "on" && !approvedBy)
      return answer({ error: "This needs your iPhone or Mac" }, 428);
    const platform = cleanPlatform(body.platform);
    const key = addKey(db, {
      point,
      deviceName: cleanDeviceName(body.deviceName, platform),
      platform,
      test,
      approvedBy,
      now: Date.now(),
      asker: askerOf(request),
    });
    if (key === "duplicate")
      return answer({ error: "That key is already here" }, 409);
    return answer({ key, first: usableKeys(db).length === 1 }, 201);
  } catch (error) {
    console.error("[approvals]", error);
    return answer({ error: "Couldn't add the key" }, 500);
  }
}

export const POST = ownerApproved(enrol, {
  action: enrolAction,
  needed: () => getMode(getDb()) === "on",
});
