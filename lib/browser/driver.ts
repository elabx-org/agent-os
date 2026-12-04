/**
 * What the chat browser's manager needs from a browser, so the real one
 * (lib/browser/cdp.ts, Chrome over its DevTools pipe) and the test rig's
 * fake (lib/browser/fake.ts, AGENTOS_FAKE_BROWSER=1) are interchangeable.
 */

import type { BrowserKey, ViewportName } from "./types";

export interface RequestSeen {
  url: string;
  /** A navigation of the page itself (not a picture, script, frame...) */
  mainFrame: boolean;
}

export interface LaunchOptions {
  executable: string;
  noSandbox: boolean;
  /** A fresh, empty folder of its own; deleted when it closes */
  profileDir: string;
  /** The egress proxy every request goes through (lib/browser/egress.ts) */
  proxyPort: number;
  viewport: ViewportName;
  /**
   * Every request the page makes, before it goes: true lets it go. The
   * proxy checks again by address
   */
  guard: (req: RequestSeen) => boolean;
  /** Something the page tried that was stopped: a window, a download */
  onNote: (text: string) => void;
  /** The browser went away by itself */
  onEnded: (why: string) => void;
}

export interface Shot {
  bytes: Buffer;
  mime: "image/png" | "image/jpeg";
}

export interface PageDriver {
  /** Load an address; resolves when it loaded, failed or timed out */
  navigate(
    url: string
  ): Promise<{ ok: true } | { ok: false; error: string; timeout?: boolean }>;
  setViewport(viewport: ViewportName): Promise<void>;
  screenshot(): Promise<Shot>;
  click(x: number, y: number): Promise<void>;
  insertText(text: string): Promise<void>;
  press(key: BrowserKey): Promise<void>;
  scroll(dy: number, x: number, y: number): Promise<void>;
  /** The page's visible text (from a world of its own), at most max */
  readText(max: number): Promise<{ text: string; title: string; url: string }>;
  /** false when there is nothing to go back to */
  back(): Promise<boolean>;
  current(): Promise<{ url: string; title: string }>;
  /** Kills it and everything it started */
  close(): Promise<void>;
  /** Kills it at once, without waiting: the server is going away */
  kill(): void;
}

export interface BrowserDriver {
  /** "fake" on the rig */
  kind: "chrome" | "fake";
  launch(opts: LaunchOptions): Promise<PageDriver>;
}
