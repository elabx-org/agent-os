import { NextRequest, NextResponse } from "next/server";
import { getDb, queries, type Session } from "@/lib/db";
import { accountsOn, withAccounts } from "@/lib/ai-accounts/server";
import { requestedAccount } from "@/lib/ai-accounts/requests";
import { switchAccount, type SwitchDeps } from "@/lib/ai-accounts/switch";
import { ownerWrite } from "@/lib/owner-approval/http";
import { ownerApproved } from "@/lib/owner-approval/gate";
import { restartAsk, spendPendingApproved } from "@/lib/owner-approval/raise";
import { restartWithStoredMode } from "@/lib/apply-pending-mode";
import { readClaudeState } from "@/lib/claude-state";
import { midTurn } from "@/lib/claude-mid-turn";
import { isRunning, launchSession, tmuxNameOf } from "@/lib/session-launch";
import { isPaused } from "@/lib/handoff-types";
import { isSettled } from "@/lib/settle-types";
import { limitWhere } from "@/lib/limits/continue-log";
import { recordNotification } from "@/lib/push/history";

type Ctx = { params: Promise<{ id: string }> };

const liveDeps: SwitchDeps = {
  running: isRunning,
  // As the restart route's whenIdle: busy stays set after an Esc until
  // Claude's idle notice, so the screen has the last word
  busy: async (session) =>
    !!readClaudeState(session.id).busy && (await midTurn(tmuxNameOf(session))),
  restart: (session, metaDir) => restartWithStoredMode(session, { metaDir }),
  launch: (session) => launchSession(session),
  // The chat's activity: a quiet line, no phone notice, no unread mark
  log: (session, label) => {
    try {
      recordNotification({
        kind: "limitNote",
        title: `Now on ${label} · ${limitWhere(session)}`,
        body: `Carries on the same conversation under ${label}`,
        sessionId: session.id,
        aboutRun: true,
      });
    } catch (error) {
      console.error("[accounts] activity line:", error);
    }
  },
  spent: spendPendingApproved,
};

/**
 * POST /api/sessions/<id>/account {account, force?, launch?} (Labs' AI
 * accounts) - moves a Claude chat to another account (an id from
 * GET /api/ai-accounts; "default" or null for the default) and carries on
 * the same conversation there (lib/ai-accounts/switch.ts). 409 {busy:
 * true} while Claude is mid-turn unless `force`; `launch: false` leaves the
 * start to the next attach. 200 {session, changed, restarted}. The
 * owner's alone (a chat gets 403); asks the phone when the restart would
 * raise its permissions, as a restart does.
 *
 * "Carry on with <account>" on a limit card is this, then the existing
 * POST /api/sessions/<id>/resume {when: "now"}.
 */
async function handlePost(request: NextRequest, { params }: Ctx) {
  if (!accountsOn())
    return NextResponse.json({ error: "off" }, { status: 404 });
  const refused = ownerWrite(request);
  if (refused) return refused;
  const { id } = await params;
  const session = queries.getSession(getDb()).get(id) as Session | undefined;
  if (!session) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }
  if ((session.agent_type || "claude") !== "claude") {
    return NextResponse.json(
      { error: "Only Claude chats have an AI account" },
      { status: 400 }
    );
  }
  if (isPaused(session) || isSettled(session)) {
    const reason = isPaused(session) ? "paused" : "settled";
    return NextResponse.json(
      { error: `This session is ${reason}`, reason },
      { status: 409 }
    );
  }
  const body = (await request.json().catch(() => null)) as {
    account?: unknown;
    force?: unknown;
    launch?: unknown;
  } | null;
  const target = requestedAccount(body?.account);
  if (!target) {
    return NextResponse.json({ error: "Name the account" }, { status: 400 });
  }
  if ("error" in target) {
    return NextResponse.json({ error: target.error }, { status: 400 });
  }

  const result = await switchAccount(
    session,
    target.id,
    { force: body?.force === true, launch: body?.launch !== false },
    liveDeps
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, ...(result.busy ? { busy: true } : {}) },
      { status: result.status }
    );
  }
  const answer = {
    session: withAccounts([result.session])[0],
    changed: result.changed,
    restarted: result.restarted,
  };
  if (result.launchError) {
    return NextResponse.json(
      {
        ...answer,
        error: `Switched but failed to start: ${result.launchError}`,
      },
      { status: 500 }
    );
  }
  return NextResponse.json(answer);
}

export const POST = ownerApproved(handlePost, { action: restartAsk });
