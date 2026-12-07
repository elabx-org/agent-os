import { NextRequest, NextResponse } from "next/server";
import {
  AccountError,
  accountsOn,
  createAccount,
  listAccountLabels,
  listAccounts,
} from "@/lib/ai-accounts/server";
import { ownerRead, ownerWrite } from "@/lib/owner-approval/http";
import { ownerApproved } from "@/lib/owner-approval/gate";
import { registerMcpFor } from "@/lib/register-mcp";

const off = () => NextResponse.json({ error: "off" }, { status: 404 });

/**
 * GET /api/ai-accounts (Labs' "Several AI accounts") - the accounts. The
 * owner's page: {accounts: AiAccount[]} with folders and sign-in state;
 * anyone else (a chat): {accounts: AiAccountLabel[]}, labels only
 */
export async function GET(request: NextRequest) {
  if (!accountsOn()) return off();
  if (ownerRead(request))
    return NextResponse.json({ accounts: listAccountLabels() });
  return NextResponse.json({ accounts: listAccounts() });
}

/**
 * POST /api/ai-accounts {label} - a new account: its folder beside
 * AgentOS's home, linked to Claude's own config for what is shared, and the
 * agent-os MCP server registered for it. 201 {account}. The owner's alone;
 * asks the phone when ask-first is on. Signing in is done in a terminal
 * (POST /api/ai-accounts/<id>/sign-in-session)
 */
async function handlePost(request: NextRequest) {
  if (!accountsOn()) return off();
  const refused = ownerWrite(request);
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as {
    label?: unknown;
  } | null;
  const port = Number(process.env.PORT || "3011");
  try {
    const account = await createAccount(body?.label, {
      registerMcp: async (dir) => {
        await registerMcpFor(dir, port);
      },
    });
    return NextResponse.json({ account }, { status: 201 });
  } catch (error) {
    if (error instanceof AccountError)
      return NextResponse.json(
        { error: error.message, ...error.extra },
        { status: error.status }
      );
    console.error("[accounts] add:", error);
    return NextResponse.json(
      { error: "Couldn't add the account" },
      { status: 500 }
    );
  }
}

export const POST = ownerApproved(handlePost);
