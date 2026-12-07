import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { queries } from "@/lib/db/queries";
import { FLAG_SESSIONS_PREFERENCE_KEY, FLAGS_PREFERENCE_KEY, getFlag, setFlagSessions, setFlags, type FlagSessions, type Flags } from "@/lib/flags";
import { requireUser } from "@/lib/user-proof";
import { noteOwnerAction } from "@/lib/owner-approval/note";
import { SNOOZE_TIMES_KEY } from "@/lib/attention/types";
import { CLAUDE_MODELS_PREFERENCE_KEY } from "@/lib/claude-models";
import { writeClaudeModels } from "@/lib/claude-models-store";
import { SERVER_NAME_PREFERENCE_KEY, normalizeServerName } from "@/lib/server-name";
import { linkHub, machinesOn, tellAllSnoozes } from "@/lib/link/server";
import { DEFAULT_REPOS_DIR, REPOS_DIR_PREFERENCE_KEY, normalizeReposDir } from "@/lib/repos-dir";
import { SIM_CHATS_PREFERENCE_KEY, SIM_PREFERENCE_KEY } from "@/lib/sim/hub-word";
import { BROWSER_PREFERENCE_KEY } from "@/lib/browser/types";
import { ownerApproved } from "@/lib/owner-approval/gate";
import { NEW_CHATS_ACCOUNT_KEY } from "@/lib/ai-accounts/types";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const key = searchParams.get("key");

  if (!key) {
    return NextResponse.json({ error: "key parameter required" }, { status: 400 });
  }

  try {
    const row = queries.getPreference(db).get(key) as { value: string } | undefined;
    return NextResponse.json({ value: row ? JSON.parse(row.value) : null });
  } catch (error) {
    console.error("Error fetching preference:", error);
    return NextResponse.json({ error: "Failed to fetch preference" }, { status: 500 });
  }
}

async function handlePut(request: Request) {
  try {
    const body = await request.json();
    const { key, value } = body;

    if (!key || typeof key !== "string") {
      return NextResponse.json({ error: "key is required" }, { status: 400 });
    }

    // Flags gate instant full access: the user's call, never an agent's
    if (key === FLAGS_PREFERENCE_KEY) {
      const proof = requireUser(request);
      // Phone approval's log only (nothing is refused): flags turned on
      noteOwnerAction(request, body);
      if (!proof.ok) {
        return NextResponse.json({ error: "user_only", reason: proof.reason }, { status: 403 });
      }
      try {
        const before = getFlag("newLook");
        const saved = setFlags((value ?? {}) as Partial<Flags>);
        // The owner's snoozes count on linked machines only with the new look
        if (getFlag("newLook") !== before) tellAllSnoozes();
        return NextResponse.json({ success: true, value: saved });
      } catch (error) {
        return NextResponse.json({ error: (error as Error).message }, { status: 400 });
      }
    }

    // Per-session overrides of the same flags: the user's call too
    if (key === FLAG_SESSIONS_PREFERENCE_KEY) {
      const proof = requireUser(request);
      if (!proof.ok) {
        return NextResponse.json({ error: "user_only", reason: proof.reason }, { status: 403 });
      }
      try {
        return NextResponse.json({ success: true, value: setFlagSessions((value ?? {}) as FlagSessions) });
      } catch (error) {
        return NextResponse.json({ error: (error as Error).message }, { status: 400 });
      }
    }

    // The snooze times are set through POST /api/attention (op "times")
    if (key === SNOOZE_TIMES_KEY) {
      return NextResponse.json({ error: "Set the snooze times in Settings, Notifications" }, { status: 400 });
    }

    // Which models new sessions run: the user's call too
    if (key === CLAUDE_MODELS_PREFERENCE_KEY) {
      const proof = requireUser(request);
      if (!proof.ok) {
        return NextResponse.json({ error: "user_only", reason: proof.reason }, { status: 403 });
      }
      return NextResponse.json({ success: true, value: writeClaudeModels(db, value) });
    }

    // What the user calls this server: kept as one clean line, or cleared
    if (key === SERVER_NAME_PREFERENCE_KEY) {
      const name = normalizeServerName(value);
      queries.upsertPreference(db).run(key, JSON.stringify(name));
      // Linked machines show it as the server's name
      if (machinesOn()) linkHub().tellUpAll();
      return NextResponse.json({ success: true, value: name });
    }

    // Where this machine keeps repositories (and clones them): the user's call
    if (key === REPOS_DIR_PREFERENCE_KEY) {
      const proof = requireUser(request);
      if (!proof.ok) {
        return NextResponse.json({ error: "user_only", reason: proof.reason }, { status: 403 });
      }
      const folder = value === null || value === "" ? null : normalizeReposDir(value);
      if (value !== null && value !== "" && !folder) {
        return NextResponse.json({ error: "Give a full path, like ~/code or /srv/code" }, { status: 400 });
      }
      queries.upsertPreference(db).run(key, JSON.stringify(folder));
      return NextResponse.json({ success: true, value: folder ?? DEFAULT_REPOS_DIR });
    }

    // The simulator's settings per Mac and "Let chats use the simulator" are
    // set only through POST /api/sim/settings, by the owner's page
    if (key === SIM_PREFERENCE_KEY || key === SIM_CHATS_PREFERENCE_KEY) {
      return NextResponse.json({ error: "Change the simulator in Settings, Machines" }, { status: 400 });
    }

    // Chats' browser (the switch, the allowed sites) is set only through
    // POST /api/browser/settings, by the owner's page
    if (key === BROWSER_PREFERENCE_KEY) {
      return NextResponse.json({ error: "Change the browser in Settings, Browser" }, { status: 400 });
    }

    // The account new chats start on is set only through PATCH
    // /api/ai-accounts/<id> {forNewChats}, by the owner's page
    if (key === NEW_CHATS_ACCOUNT_KEY) {
      return NextResponse.json({ error: "Change it in Settings, AI accounts" }, { status: 400 });
    }

    queries.upsertPreference(db).run(key, JSON.stringify(value));
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Error upserting preference:", error);
    return NextResponse.json({ error: "Failed to save preference" }, { status: 500 });
  }
}

export const PUT = ownerApproved(handlePut);
