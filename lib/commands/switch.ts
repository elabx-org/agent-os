/**
 * Whether chats may run commands on this server itself without asking: a
 * file of the user's (${AGENT_OS_HOME}/commands-here.json, 0600), off when
 * it is missing or unreadable. Linked machines keep theirs on the hub
 * (machines.commands). Changed only through PUT /api/commands/settings,
 * which only the user may call. Server only.
 */

import fs from "fs";
import path from "path";
import { agentosHome } from "./exec";

const file = () => path.join(agentosHome(), "commands-here.json");

export function commandsHere(): boolean {
  try {
    const value = JSON.parse(fs.readFileSync(file(), "utf8")) as {
      on?: unknown;
    };
    return value?.on === true;
  } catch {
    return false;
  }
}

export function setCommandsHere(on: boolean): void {
  const target = file();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ on }), { mode: 0o600 });
  fs.renameSync(tmp, target);
}
