/**
 * What this Mac can do with the simulator, for Settings and the page
 * (POST /api/sim op "here"). Reads only: it never builds the helper.
 */
import path from "node:path";
import os from "node:os";
import { findXcode, helperState, realDeps } from "./build";
import { SIMHELPER_VERSION } from "./wire";
import { fakeSim } from "./platform";
import {
  SIM_V,
  type SimHere,
  type SimHereState,
  type SimSettings,
} from "./protocol";
import {
  FAKE_BUILD,
  existingSession,
  isBuilding,
  thisMacName,
} from "./sessions";
import { listDevices } from "./simctl";
import { readUsage, usageViews } from "./usage";
import { chatsOn } from "./chat-switch";
import type { SimChatsHere } from "./chat-types";
import { hubAgents, hubCommands } from "../link/machine";

function agentHome(): string {
  return process.env.AGENT_OS_HOME || path.join(os.homedir(), ".agent-os");
}

export function hereText(
  state: SimHereState,
  mac: string,
  xcode: string | null
): string | null {
  switch (state) {
    case "no_xcode":
      return `The simulator needs Xcode on ${mac}. Install Xcode from the App Store and open it once. Then check again.`;
    case "license":
      return `Open Xcode once on ${mac} and accept its license. Then check again.`;
    case "failed":
      return `AgentOS couldn't set up the live picture on ${mac}. Showing a still every 2 seconds instead.`;
    case "unsupported":
      return `Live picture isn't available with Xcode ${xcode ?? "on this Mac"} yet. Showing a still every 2 seconds.`;
    case "building":
      return `Setting up the live picture on ${mac}. The first time takes about a minute.`;
    default:
      return null;
  }
}

export async function simHere(
  settings: SimSettings,
  simDir: string,
  building = isBuilding()
): Promise<SimHere> {
  const mac = thisMacName();
  const fake = fakeSim();
  const xc = fake
    ? FAKE_BUILD.state === "ready"
      ? FAKE_BUILD.xcode
      : null
    : await findXcode(realDeps(mac)).then((x) => ("missing" in x ? null : x));
  const st = fake
    ? { state: "ready" as const, at: Date.now(), xcode: "27B52", hash: "fake" }
    : helperState(agentHome());
  const devices = await listDevices(0);
  let state: SimHereState = "ready";
  if (!xc) state = "no_xcode";
  else if (building) state = "building";
  else if (
    st &&
    st.xcode === xc.build &&
    st.state !== "ready" &&
    st.state !== "not_mac"
  )
    state = st.state;
  const runtimes = [...new Set(devices.map((d) => d.runtime))];
  const running = devices.filter((d) => d.state === "booted").length;
  return {
    v: SIM_V,
    state,
    text: hereText(state, mac, xc?.version ?? null),
    xcode: xc ? { version: xc.version, build: xc.build } : null,
    xcodePath: xc ? path.dirname(path.dirname(xc.developerDir)) : null,
    runtimes,
    deviceCount: devices.length,
    helper:
      st && st.state === "ready" && xc && st.xcode === xc.build
        ? { version: SIMHELPER_VERSION, built: true }
        : null,
    checkedAt: st?.at ?? null,
    settings,
    running,
    recent: usageViews(readUsage(simDir), 5),
    chats: chatsHere(simDir),
  };
}

/**
 * "Let chats use the simulator" here, and whether a chat may also install
 * (the hub let its sessions use this Mac and allowed commands here)
 */
export function chatsHere(simDir: string): SimChatsHere {
  return {
    on: chatsOn(simDir),
    installs: hubCommands() && hubAgents() === true,
  };
}

export { existingSession };
