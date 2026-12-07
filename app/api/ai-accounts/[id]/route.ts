import { NextRequest, NextResponse } from "next/server";
import {
  AccountError,
  accountsOn,
  removeAccount,
  renameAccount,
} from "@/lib/ai-accounts/server";
import { ownerWrite } from "@/lib/owner-approval/http";
import { ownerApproved } from "@/lib/owner-approval/gate";

type Ctx = { params: Promise<{ id: string }> };

const off = () => NextResponse.json({ error: "off" }, { status: 404 });

function failed(error: unknown, what: string) {
  if (error instanceof AccountError)
    return NextResponse.json(
      { error: error.message, ...error.extra },
      { status: error.status }
    );
  console.error(`[accounts] ${what}:`, error);
  return NextResponse.json({ error: `Couldn't ${what}` }, { status: 500 });
}

/** PATCH /api/ai-accounts/<id> {label} - renames it. {account} */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  if (!accountsOn()) return off();
  const refused = ownerWrite(request);
  if (refused) return refused;
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as {
    label?: unknown;
  } | null;
  try {
    return NextResponse.json({ account: renameAccount(id, body?.label) });
  } catch (error) {
    return failed(error, "rename the account");
  }
}

/**
 * DELETE /api/ai-accounts/<id> - removes it: 409 {error, chats} while
 * chats are on it, 400 for the default. Its folder is moved aside as
 * `<id>.removed-<ms>`, never deleted; nothing it links to is touched.
 * {ok, movedTo}. Asks the phone when ask-first is on
 */
async function handleDelete(request: NextRequest, { params }: Ctx) {
  if (!accountsOn()) return off();
  const refused = ownerWrite(request);
  if (refused) return refused;
  const { id } = await params;
  try {
    const { movedTo } = removeAccount(id);
    return NextResponse.json({ ok: true, movedTo });
  } catch (error) {
    return failed(error, "remove the account");
  }
}

export const DELETE = ownerApproved(handleDelete);
