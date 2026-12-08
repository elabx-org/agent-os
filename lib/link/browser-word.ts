/**
 * The chat browser on a linked machine (lib/browser): the machine names
 * CAP_BROWSER in its hello only when it can run one (a Chrome, Edge or
 * Chromium already installed there, or the rig's fake; nothing is ever
 * downloaded). The hub names it in its welcome, and tells such a machine,
 * on a sealed link only, one boolean: whether its own chats may use the
 * browser there (Labs' Browser for chats on the hub and the owner's switch
 * for that machine in Settings, Browser). The machine takes the word only
 * from a hub that proved its identity on a sealed link and named the
 * capability (lib/link/client.ts setBrowser); anything else is off. Pure.
 */

export const CAP_BROWSER = "browser1";

/** The word as the machine keeps it: only a proven, sealed hub's true is on */
export function browserWordOf(
  raw: unknown,
  able: { sealed: boolean; proven: boolean; named: boolean }
): boolean {
  return able.sealed && able.proven && able.named && raw === true;
}
