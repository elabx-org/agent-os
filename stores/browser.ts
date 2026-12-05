import { proxy } from "valtio";
import { closeWorkBeside } from "@/stores/coordinator";

/**
 * Labs' Browser for chats on this device: on the open Duo, whether the
 * chat's browser sits on the right page beside it. It shares that page
 * with the simulator: the browser shows while it is open, the simulator
 * opening puts it away (stores/simulator.ts openSimBeside)
 */
export const browserStore = proxy({
  besideOpen: false,
});

export function openBrowserBeside() {
  // The right page is the browser's now, not the coordinator's Work
  closeWorkBeside();
  browserStore.besideOpen = true;
}

export function closeBrowserBeside() {
  browserStore.besideOpen = false;
}
