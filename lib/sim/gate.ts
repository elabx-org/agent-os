/**
 * Whether the simulator is on here, for a request or a socket on the Mac:
 * one that came down the link follows its proven hub's word (lib/link
 * client.ts setSim: a sealed link, a proven hub that named "sim1"); one
 * from a page on this Mac itself follows this Mac's own Labs flag.
 */
import { getFlag } from "../flags";
import { LINK_LOCAL_HEADER, linkMarked } from "../edge-trust";
import type { SimWord } from "../link/sim-word";
import { SIM_SETTINGS_DEFAULT, type SimSettings } from "./protocol";

/** What the proven hub said on this link; null when it said nothing */
export function hubSimWord(): SimWord | null {
  const c = (
    globalThis as { __agentosLinkClient?: { sim?: SimWord | null } | null }
  ).__agentosLinkClient;
  return c?.sim ?? null;
}

/** The request came down the link from the hub (the link client's mark) */
export function viaLink(headers: Headers | Record<string, unknown>): boolean {
  const value =
    headers instanceof Headers
      ? headers.get(LINK_LOCAL_HEADER)
      : (headers as Record<string, string | string[] | undefined>)[
          LINK_LOCAL_HEADER
        ];
  if (!value) return false;
  return linkMarked({ [LINK_LOCAL_HEADER]: value } as never);
}

/** The simulator is on for this caller */
export function simOnFor(link: boolean): boolean {
  if (link) return hubSimWord()?.on === true;
  try {
    return getFlag("simulator");
  } catch {
    return false;
  }
}

/** Keep-alive and most at once: the hub's word when it gave one, else the defaults */
export function simSettingsHere(): SimSettings {
  const w = hubSimWord();
  return w
    ? { keepMinutes: w.keepMinutes, most: w.most }
    : { ...SIM_SETTINGS_DEFAULT };
}
