/**
 * Whether a terminal may tell tmux its size. tmux sizes a window to the
 * client that resized it last, so a terminal in a hidden tab (still at an
 * old or squeezed size) shrank the session for everyone: a few columns of
 * text and the rest dots. Only one on screen, at a usable size, resizes
 */
export const MIN_TERMINAL_COLS = 20;
export const MIN_TERMINAL_ROWS = 2;

/**
 * A box around the terminal can ask for a minimum width (data-term-min, in
 * px): the New look's side by side, whose terminal side is never meant to
 * be narrower. Narrower means it's mid-change (the window shrinking past
 * where the pane falls back to one view), so nothing is sent
 */
export const TERM_MIN_ATTR = "data-term-min";

/**
 * Whether the page is in use: on screen, or focused (WebKit has been seen
 * to miss a return to the iOS app's foreground, so a page the user is
 * touching counts whatever it says). A hidden page (a background tab, the
 * iOS app in the background) still has its layout, so its terminal looks
 * shown, but its size must not take the window from the one in use.
 */
export function pageInUse(
  doc: Pick<Document, "visibilityState"> & { hasFocus?: () => boolean }
): boolean {
  return doc.visibilityState !== "hidden" || !!doc.hasFocus?.();
}

type SizedBox = Pick<HTMLElement, "clientWidth"> & {
  getAttribute?: (name: string) => string | null;
};

export function canSendTerminalSize(
  el:
    | (Pick<HTMLElement, "offsetParent" | "clientWidth"> & {
        closest?: (selector: string) => SizedBox | Element | null;
      })
    | null
    | undefined,
  cols: number,
  rows: number,
  /** pageInUse(document): a hidden page's terminal says nothing */
  inUse = true
): boolean {
  if (!inUse) return false;
  if (!el || el.offsetParent === null || el.clientWidth <= 0) return false;
  const box = el.closest?.(`[${TERM_MIN_ATTR}]`) as SizedBox | null;
  if (box) {
    const min = Number(box.getAttribute?.(TERM_MIN_ATTR));
    if (Number.isFinite(min) && min > 0 && box.clientWidth < min) return false;
  }
  return cols >= MIN_TERMINAL_COLS && rows >= MIN_TERMINAL_ROWS;
}
