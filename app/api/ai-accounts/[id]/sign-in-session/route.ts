import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getDb, queries, type Session } from "@/lib/db";
import {
  accountStore,
  accountsOn,
  setSessionAccount,
} from "@/lib/ai-accounts/server";
import { launchSession } from "@/lib/session-launch";
import { ownerWrite } from "@/lib/owner-approval/http";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/ai-accounts/<id>/sign-in-session (Labs' AI accounts) - a
 * terminal for signing the account in: a shell session whose launch
 * exports the account's CLAUDE_CONFIG_DIR and starts Claude, where the
 * owner types /login (AgentOS never sees the credentials). The shell stays
 * under that config when Claude quits. 201 {sessionId, session}. The
 * owner's alone; not for the default account (sign in to Claude itself)
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  if (!accountsOn())
    return NextResponse.json({ error: "off" }, { status: 404 });
  const refused = ownerWrite(request);
  if (refused) return refused;
  const { id } = await params;
  const row = accountStore().get(id);
  if (!row) {
    return NextResponse.json({ error: "No such account" }, { status: 404 });
  }
  if (row.is_default || !row.dir) {
    return NextResponse.json(
      { error: "The default account signs in in Claude itself" },
      { status: 400 }
    );
  }
  const db = getDb();
  const sessionId = randomUUID();
  queries
    .createSession(db)
    .run(
      sessionId,
      `Sign in: ${row.label}`,
      `shell-${sessionId}`,
      "~",
      null,
      "sonnet",
      null,
      "sessions",
      "shell",
      0,
      0,
      "uncategorized"
    );
  setSessionAccount(sessionId, row.id);
  const session = queries.getSession(db).get(sessionId) as Session;
  try {
    await launchSession(session);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json(
      { sessionId, session, error: `Created but failed to start: ${message}` },
      { status: 500 }
    );
  }
  return NextResponse.json({ sessionId, session }, { status: 201 });
}
