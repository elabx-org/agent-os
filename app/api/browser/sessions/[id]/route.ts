import {
  browserBody,
  browserFailed,
  browserJson,
  ownerGuard,
} from "@/lib/browser/guard";
import { getDb, queries, type Project } from "@/lib/db";
import { engineFor } from "@/lib/browser/engine";
import { browserHub, chatWho } from "@/lib/browser/server";
import { readBrowserSettings } from "@/lib/browser/settings";
import { CHAT_SESSION_RE } from "@/lib/browser/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

// GET /api/browser/sessions/[id] - one chat's browser for the owner's
// panel: open or not, where it is, what it asks, what it did (BrowserView).
// The owner's page only; 404 with Labs' Browser for chats off
export async function GET(request: Request, { params }: Params) {
  const guard = ownerGuard(request, "read");
  if (guard) return guard.refuse;
  const { id } = await params;
  if (!CHAT_SESSION_RE.test(id))
    return browserJson({ error: "not_found" }, 404);
  try {
    const who = chatWho(id);
    const s = readBrowserSettings();
    const project = who?.projectId
      ? (queries.getProject(getDb()).get(who.projectId) as Project | undefined)
      : undefined;
    return browserJson({
      ...browserHub().view(id, who?.title ?? "A chat"),
      switchOn: s.on,
      engine: (await engineFor(s.chromePath)).state,
      projectName: project?.name ?? null,
    });
  } catch (error) {
    return browserFailed(error);
  }
}

// POST /api/browser/sessions/[id] {op, ...} - the owner on a chat's
// browser: stop, answer an ask (once, always for the project, no), take
// over and hand back, and input from their own screen (click, type, key,
// scroll, back), which takes over by itself. The owner's page with its
// fresh proof only; never a chat
export async function POST(request: Request, { params }: Params) {
  const guard = ownerGuard(request, "owner");
  if (guard) return guard.refuse;
  const { id } = await params;
  if (!CHAT_SESSION_RE.test(id))
    return browserJson({ error: "not_found" }, 404);
  const read = await browserBody(request);
  if ("refuse" in read) return read.refuse;
  try {
    const r = await browserHub().ownerCall(id, read.body);
    return browserJson(r.body, r.status);
  } catch (error) {
    return browserFailed(error);
  }
}
