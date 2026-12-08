/**
 * The owner's chat browser settings on this server, kept as one preference
 * (key "chatBrowser", no migration): "Let chats use a browser", which
 * Chrome, the sandbox switch, the allowed sites and the last week's asks.
 * Written only by the owner's routes (app/api/browser/settings and the
 * panel's answers); PUT /api/preferences refuses this key. Server only.
 */

import { getDb, queries } from "../db";
import { getFlag } from "../flags";
import { hubUp, isMachineMode, readLinkConfig } from "../link/machine";
import { settingsOf, withAllowed } from "./rules";
import {
  BROWSER_PREFERENCE_KEY,
  RECENT_MAX,
  type BrowserSettings,
  type RecentAsk,
} from "./types";

/** Labs' chat browser is on, and this is a server, not a linked machine */
export function browserLabOn(): boolean {
  try {
    return getFlag("chatBrowser") && !isMachineMode();
  } catch {
    return false;
  }
}

/**
 * On a linked machine: its own chats may use a browser here. Only what its
 * proven hub said on a sealed link (lib/link/client.ts setBrowser): Labs'
 * Browser for chats on the hub and the owner's switch for this machine
 */
export function machineBrowserOn(): boolean {
  try {
    if (!isMachineMode()) return false;
    const c = (
      globalThis as { __agentosLinkClient?: { browser?: unknown } | null }
    ).__agentosLinkClient;
    return c?.browser === true;
  } catch {
    return false;
  }
}

/** A browser may run here: the server's Labs flag, or a machine's word */
export function browserHereOn(): boolean {
  return browserLabOn() || machineBrowserOn();
}

/** What the owner calls this linked machine */
export function machineName(): string {
  try {
    return hubUp().name || readLinkConfig()?.name || "this machine";
  } catch {
    return "this machine";
  }
}

function readRaw(): unknown {
  try {
    const row = queries.getPreference(getDb()).get(BROWSER_PREFERENCE_KEY) as
      | { value: string }
      | undefined;
    return row ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
}

export function readBrowserSettings(now = Date.now()): BrowserSettings {
  return settingsOf(readRaw(), now);
}

/** Read, change and write in one transaction */
export function changeBrowserSettings(
  fn: (s: BrowserSettings) => BrowserSettings,
  now = Date.now()
): BrowserSettings {
  const db = getDb();
  let out: BrowserSettings = readBrowserSettings(now);
  db.transaction(() => {
    out = fn(settingsOf(readRaw(), now));
    queries
      .upsertPreference(db)
      .run(BROWSER_PREFERENCE_KEY, JSON.stringify(out));
  })();
  return out;
}

export function addAllowed(
  host: string,
  projectId: string | null,
  now = Date.now()
): BrowserSettings {
  return changeBrowserSettings(
    (s) => ({
      ...s,
      allow: withAllowed(s.allow, { host, projectId }, true, now),
    }),
    now
  );
}

export function removeAllowed(
  host: string,
  projectId: string | null
): BrowserSettings {
  return changeBrowserSettings((s) => ({
    ...s,
    allow: withAllowed(s.allow, { host, projectId }, false, 0),
  }));
}

export function noteRecent(ask: RecentAsk): void {
  try {
    changeBrowserSettings((s) => ({
      ...s,
      recent: [ask, ...s.recent].slice(0, RECENT_MAX),
    }));
  } catch (error) {
    console.error("[browser] noting an ask:", error);
  }
}
