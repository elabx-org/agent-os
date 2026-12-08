import { getDb, queries, type Project } from "@/lib/db";
import { engineCandidates, engineFor } from "@/lib/browser/engine";
import { fakeBrowserOn } from "@/lib/browser/fake";
import { browserFailed, browserJson, ownerGuard } from "@/lib/browser/guard";
import { machineViews } from "@/lib/browser/machines";
import { browserHub } from "@/lib/browser/server";
import { readBrowserSettings } from "@/lib/browser/settings";
import { BROWSERS_MAX, type BrowserSettingsView } from "@/lib/browser/types";

export const dynamic = "force-dynamic";

// GET /api/browser - Settings, Browser: the switch, which Chrome, the
// allowed sites, recent asks, what is open now. The owner's page only;
// 404 with Labs' Browser for chats off
export async function GET(request: Request) {
  const guard = ownerGuard(request, "read");
  if (guard) return guard.refuse;
  try {
    const s = readBrowserSettings();
    const projects = (queries.getAllProjects(getDb()).all() as Project[]).map(
      (p) => ({ id: p.id, name: p.name })
    );
    const view: BrowserSettingsView = {
      on: s.on,
      noSandbox: s.noSandbox,
      engine: await engineFor(s.chromePath),
      candidates: fakeBrowserOn() ? [] : engineCandidates(),
      allow: s.allow,
      recent: s.recent,
      open: browserHub().openSessions(),
      projects,
      most: BROWSERS_MAX,
      machines: machineViews(),
    };
    return browserJson(view);
  } catch (error) {
    return browserFailed(error);
  }
}
