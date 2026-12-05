import { proxy } from "valtio";

/**
 * Labs' Coordinator chats on this device: on the open Duo, whether the
 * coordinator's Work sits on the right page beside it. It shares that
 * page with the simulator and the browser: opening either of those puts
 * Work away (stores/simulator.ts, stores/browser.ts), and opening Work
 * puts them away (components/Coordinator/useOpenWork.ts)
 */
export const workStore = proxy({
  besideOpen: false,
});

export function closeWorkBeside() {
  workStore.besideOpen = false;
}
