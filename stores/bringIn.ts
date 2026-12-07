import { proxy } from "valtio";

/**
 * Labs' "Bring in chats from the terminal": the sheet's open state, so New
 * and All sessions open the same sheet (components/BringIn)
 */
export const bringInStore = proxy<{ open: boolean }>({ open: false });

export function openBringIn() {
  bringInStore.open = true;
}

export function closeBringIn() {
  bringInStore.open = false;
}
