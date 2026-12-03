/**
 * Starting and stopping a simulator on this Mac, shared by the owner's page
 * (app/api/sim/route.ts) and a chat (lib/sim/chat-mac.ts): the same "most at
 * once" rule, the same start mark (lib/sim/started.ts: only a device
 * AgentOS started may be stopped) and the same stop. Server only.
 */
import type { SimSettings } from "./protocol";
import { liveCount, stopDevice } from "./sessions";
import {
  forgetDeviceList,
  listDevices,
  simctl,
  type ListedDevice,
} from "./simctl";
import { markStarted } from "./started";

export type StartResult =
  | { already: "booted" | "booting" }
  | { most: number }
  | { failed: true }
  | { started: true };

/**
 * Boots a device within "most at once"; onStarted writes the usage line.
 * `chat`: the chat session starting it (the start mark says so, and only
 * that chat may stop it); left out for the owner
 */
export async function startDevice(
  device: ListedDevice,
  settings: SimSettings,
  dir: string,
  onStarted: () => void,
  chat?: string
): Promise<StartResult> {
  if (device.state === "booted" || device.state === "booting")
    return { already: device.state };
  const list = await listDevices(0);
  const booted = list.filter(
    (d) => d.state === "booted" || d.state === "booting"
  ).length;
  if (booted >= settings.most || liveCount() >= settings.most)
    return { most: settings.most };
  const r = await simctl().boot(device.udid);
  forgetDeviceList();
  if (r.code !== 0) return { failed: true };
  markStarted(dir, device.udid, Date.now(), chat);
  onStarted();
  void simctl()
    .bootstatus(device.udid)
    .catch(() => null)
    .finally(() => forgetDeviceList());
  return { started: true };
}

export { stopDevice };
