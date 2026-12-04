/**
 * The chat browser on this server: the one BrowserHub, with the real
 * world plugged in (Chrome, or the rig's fake with AGENTOS_FAKE_BROWSER=1;
 * DNS; the owner's settings; the servers the chat's own project started).
 * On globalThis, so every route shares it; killed with the server.
 * Server only.
 */

import { getDb, queries, type Session } from "../db";
import { proxyConfig } from "../port-proxy-config";
import { isRefusedPort } from "../port-proxy-target";
import { publicOrigin } from "../public-origin";
import { agentOsHome } from "../push/config";
import { chromeDriver } from "./cdp";
import { systemResolver } from "./egress";
import { fakeBrowserOn, fakeDriver, fakeResolver } from "./fake";
import { BrowserHub, type ChatWho } from "./manager";
import { ALLOW_MAX } from "./types";
import {
  addAllowed,
  browserLabOn,
  noteRecent,
  readBrowserSettings,
} from "./settings";

async function ownPorts(who: ChatWho): Promise<Set<number>> {
  const { listRunning } = await import("../running");
  const servers = await listRunning();
  return new Set(
    servers
      .filter(
        (s) =>
          s.sessionId === who.sessionId ||
          (who.projectId !== null && s.projectId === who.projectId)
      )
      .map((s) => s.port)
  );
}

function sessionAlive(id: string): boolean {
  try {
    return !!queries.getSession(getDb()).get(id);
  } catch {
    return true;
  }
}

const shared = globalThis as typeof globalThis & {
  __agentosChatBrowser?: BrowserHub;
};

export function browserHub(): BrowserHub {
  if (shared.__agentosChatBrowser) return shared.__agentosChatBrowser;
  const fake = fakeBrowserOn();
  if (fake)
    console.warn(
      "[browser] AGENTOS_FAKE_BROWSER is set: chats' browser is simulated."
    );
  const hub = new BrowserHub({
    driver: fake ? fakeDriver : chromeDriver,
    resolve: fake ? fakeResolver : systemResolver,
    now: () => Date.now(),
    settings: () => readBrowserSettings(),
    labOn: browserLabOn,
    ports: ownPorts,
    refusedPort: (port) => isRefusedPort(port, proxyConfig()),
    preview: () => ({
      origin: publicOrigin(),
      subdomainBase: proxyConfig().subdomainBase,
    }),
    home: agentOsHome(),
    sessionAlive,
    noteRecent,
    allowAlways: (host, projectId) => {
      // A full list keeps what the owner already chose
      const allow = readBrowserSettings().allow;
      if (allow.length >= ALLOW_MAX) return;
      addAllowed(host, projectId);
    },
  });
  shared.__agentosChatBrowser = hub;
  // The pipe closing ends Chrome too; this also takes the profiles
  process.once("exit", () => hub.killAllNow());
  return hub;
}

/** The chat as this server knows it (never as the chat says it) */
export function chatWho(sessionId: string): ChatWho | null {
  const session = queries.getSession(getDb()).get(sessionId) as
    | Session
    | undefined;
  if (!session) return null;
  const name = (session.name ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ");
  return {
    sessionId: session.id,
    title: name.trim().slice(0, 60) || "A chat",
    projectId: session.project_id ?? null,
  };
}
