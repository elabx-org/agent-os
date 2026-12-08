/**
 * The real chat browser: Chrome or Chromium the owner set in Settings,
 * started headless with a throwaway profile, driven over its DevTools
 * pipe (--remote-debugging-pipe: no debugging port any other process
 * could reach). Every request is paused (Fetch) and checked before it
 * goes, and goes only through the egress proxy; new windows are closed,
 * downloads denied, dialogs dismissed, file pickers never open, and
 * permission prompts are denied. Server only.
 */

import { spawn, type ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type { BrowserDriver, LaunchOptions, PageDriver, Shot } from "./driver";
import { NAV_TIMEOUT_MS, SHOT_MAX, VIEWPORTS, type BrowserKey } from "./types";

type Params = Record<string, unknown>;
type Listener = (params: Params, sessionId?: string) => void;

const START_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 20_000;

/** JSON messages, each ended by a NUL byte, both ways */
class Pipe {
  private id = 0;
  private buffer = "";
  private waiting = new Map<
    number,
    { resolve: (v: Params) => void; reject: (e: Error) => void }
  >();
  private listeners = new Map<string, Set<Listener>>();
  private closed = false;

  constructor(
    private readonly out: Writable,
    input: Readable
  ) {
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => this.read(chunk));
    input.on("close", () => this.end());
    out.on("error", () => this.end());
  }

  private read(chunk: string) {
    this.buffer += chunk;
    let at: number;
    while ((at = this.buffer.indexOf("\0")) !== -1) {
      const text = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      let msg: {
        id?: number;
        method?: string;
        params?: Params;
        result?: Params;
        error?: { message?: string };
        sessionId?: string;
      };
      try {
        msg = JSON.parse(text);
      } catch {
        continue;
      }
      if (typeof msg.id === "number") {
        const w = this.waiting.get(msg.id);
        this.waiting.delete(msg.id);
        if (!w) continue;
        if (msg.error) w.reject(new Error(msg.error.message ?? "CDP error"));
        else w.resolve(msg.result ?? {});
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? [])
          fn(msg.params ?? {}, msg.sessionId);
      }
    }
  }

  private end() {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waiting.values()) w.reject(new Error("closed"));
    this.waiting.clear();
    for (const fn of this.listeners.get("__closed") ?? []) fn({});
  }

  send(method: string, params: Params = {}, sessionId?: string) {
    if (this.closed) return Promise.reject(new Error("closed"));
    const id = ++this.id;
    return new Promise<Params>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`${method} timed out`));
      }, CALL_TIMEOUT_MS);
      this.waiting.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.out.write(
        `${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`
      );
    });
  }

  on(method: string, fn: Listener): () => void {
    let set = this.listeners.get(method);
    if (!set) this.listeners.set(method, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  }
}

const KEYS: Record<BrowserKey, { code: string; vk: number; text?: string }> = {
  Enter: { code: "Enter", vk: 13, text: "\r" },
  Tab: { code: "Tab", vk: 9 },
  Backspace: { code: "Backspace", vk: 8 },
  Escape: { code: "Escape", vk: 27 },
  ArrowUp: { code: "ArrowUp", vk: 38 },
  ArrowDown: { code: "ArrowDown", vk: 40 },
  ArrowLeft: { code: "ArrowLeft", vk: 37 },
  ArrowRight: { code: "ArrowRight", vk: 39 },
  PageUp: { code: "PageUp", vk: 33 },
  PageDown: { code: "PageDown", vk: 34 },
  Home: { code: "Home", vk: 36 },
  End: { code: "End", vk: 35 },
};

/** Linux's own: macOS has no /dev/shm, and keeps passwords in its keychain */
const LINUX_ONLY = new Set([
  "--password-store=basic",
  "--disable-dev-shm-usage",
]);

/**
 * Chrome's switches: nothing of the owner's, nothing phoning home. Always
 * headless (no window), always its own throwaway profile. On macOS (a
 * linked Mac's chats) also never the keychain (--use-mock-keychain, so no
 * keychain prompt), never without its sandbox, and nothing Linux-only
 */
export function chromeArgs(
  o: LaunchOptions,
  platform: NodeJS.Platform = process.platform
): string[] {
  const args = baseArgs(o);
  if (platform !== "darwin") return args;
  return args.filter((a) => !LINUX_ONLY.has(a) && a !== "--no-sandbox");
}

function baseArgs(o: LaunchOptions): string[] {
  const v = VIEWPORTS[o.viewport];
  return [
    `--user-data-dir=${o.profileDir}`,
    "--remote-debugging-pipe",
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-sync",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-client-side-phishing-detection",
    "--disable-domain-reliability",
    "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,CertificateTransparencyComponentUpdater",
    "--no-pings",
    "--password-store=basic",
    "--use-mock-keychain",
    "--mute-audio",
    "--deny-permission-prompts",
    "--disable-dev-shm-usage",
    `--proxy-server=http://127.0.0.1:${o.proxyPort}`,
    // Loopback goes through the proxy too, so it is checked like the rest
    "--proxy-bypass-list=<-loopback>",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    `--window-size=${v.w},${v.h}`,
    ...(o.noSandbox ? ["--no-sandbox"] : []),
    "about:blank",
  ];
}

function killGroup(child: ChildProcess) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
}

export const chromeDriver: BrowserDriver = {
  kind: "chrome",
  async launch(o: LaunchOptions): Promise<PageDriver> {
    const child: ChildProcess = spawn(o.executable, chromeArgs(o), {
      stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
      // Its own process group, so closing it takes every helper with it
      detached: true,
      env: {
        NODE_ENV: process.env.NODE_ENV,
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        LANG: process.env.LANG ?? "en_US.UTF-8",
        // Nothing of the owner's: home, config and cache are the profile's
        HOME: o.profileDir,
        XDG_CONFIG_HOME: `${o.profileDir}/.config`,
        XDG_CACHE_HOME: `${o.profileDir}/.cache`,
      },
    });
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (d: string) => {
      stderr = (stderr + d).slice(-2000);
    });
    const pipe = new Pipe(
      child.stdio[3] as Writable,
      child.stdio[4] as Readable
    );
    let ended = false;
    const end = (why: string) => {
      if (ended) return;
      ended = true;
      o.onEnded(why);
    };
    child.on("exit", () => end("The browser stopped"));
    child.on("error", () => end("The browser didn't start"));
    pipe.on("__closed", () => end("The browser stopped"));

    const fail = (e: unknown): never => {
      killGroup(child);
      const why = /No usable sandbox/i.test(stderr)
        ? "Chrome's sandbox isn't available here. Turn on Run without Chrome's sandbox in Settings, Browser"
        : e instanceof Error
          ? e.message
          : "The browser didn't start";
      throw new Error(why);
    };

    let page = "";
    try {
      await Promise.race([
        pipe.send("Browser.getVersion"),
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error("The browser didn't start")),
            START_TIMEOUT_MS
          )
        ),
      ]);
      await pipe.send("Browser.setDownloadBehavior", { behavior: "deny" });
      const { targetInfos } = (await pipe.send("Target.getTargets")) as {
        targetInfos: { targetId: string; type: string }[];
      };
      let target = targetInfos.find((t) => t.type === "page")?.targetId;
      if (!target)
        target = (
          (await pipe.send("Target.createTarget", { url: "about:blank" })) as {
            targetId: string;
          }
        ).targetId;
      const ours = target;
      // New windows and tabs: closed as they open
      pipe.on("Target.targetCreated", (p) => {
        const info = p.targetInfo as { targetId: string; type: string };
        if (info?.type === "page" && info.targetId !== ours) {
          o.onNote("Closed a new window the page opened");
          void pipe
            .send("Target.closeTarget", { targetId: info.targetId })
            .catch(() => {});
        }
      });
      await pipe.send("Target.setDiscoverTargets", { discover: true });
      page = (
        (await pipe.send("Target.attachToTarget", {
          targetId: target,
          flatten: true,
        })) as { sessionId: string }
      ).sessionId;
    } catch (e) {
      fail(e);
    }

    const call = (method: string, params: Params = {}) =>
      pipe.send(method, params, page);

    let mainFrame = "";
    pipe.on("Fetch.requestPaused", (p, sid) => {
      if (sid !== page) return;
      const request = p.request as { url: string };
      const allowed = o.guard({
        url: request.url,
        mainFrame: p.resourceType === "Document" && p.frameId === mainFrame,
      });
      void (
        allowed
          ? call("Fetch.continueRequest", { requestId: p.requestId })
          : call("Fetch.failRequest", {
              requestId: p.requestId,
              errorReason: "BlockedByClient",
            })
      ).catch(() => {});
    });
    pipe.on("Page.javascriptDialogOpening", (_p, sid) => {
      if (sid !== page) return;
      o.onNote("Dismissed a dialog the page opened");
      void call("Page.handleJavaScriptDialog", { accept: false }).catch(
        () => {}
      );
    });
    pipe.on("Page.fileChooserOpened", (_p, sid) => {
      if (sid === page) o.onNote("The page asked for a file; none was given");
    });
    pipe.on("Page.downloadWillBegin", (_p, sid) => {
      if (sid === page) o.onNote("Refused a download");
    });

    const loads = new Set<() => void>();
    pipe.on("Page.loadEventFired", (_p, sid) => {
      if (sid !== page) return;
      for (const fn of loads) fn();
    });
    const waitLoad = (ms: number) =>
      new Promise<boolean>((resolve) => {
        const done = (v: boolean) => {
          clearTimeout(timer);
          loads.delete(on);
          resolve(v);
        };
        const on = () => done(true);
        const timer = setTimeout(() => done(false), ms);
        loads.add(on);
      });

    const setViewport = async (name: keyof typeof VIEWPORTS) => {
      const v = VIEWPORTS[name];
      await call("Emulation.setDeviceMetricsOverride", {
        width: v.w,
        height: v.h,
        deviceScaleFactor: 1,
        mobile: v.mobile,
      });
    };

    try {
      await call("Page.enable");
      await call("Network.enable");
      await call("Network.setBypassServiceWorker", { bypass: true });
      await call("Page.setInterceptFileChooserDialog", { enabled: true });
      await call("Fetch.enable", {
        patterns: [{ urlPattern: "*", requestStage: "Request" }],
      });
      await setViewport(o.viewport);
      const tree = (await call("Page.getFrameTree")) as {
        frameTree: { frame: { id: string } };
      };
      mainFrame = tree.frameTree.frame.id;
    } catch (e) {
      fail(e);
    }

    const history = async () =>
      (await call("Page.getNavigationHistory")) as {
        currentIndex: number;
        entries: { id: number; url: string; title: string }[];
      };

    const shot = async (): Promise<Shot> => {
      const png = (await call("Page.captureScreenshot", {
        format: "png",
      })) as { data: string };
      let bytes = Buffer.from(png.data, "base64");
      if (bytes.length <= SHOT_MAX) return { bytes, mime: "image/png" };
      for (const quality of [80, 60, 40]) {
        const jpg = (await call("Page.captureScreenshot", {
          format: "jpeg",
          quality,
        })) as { data: string };
        bytes = Buffer.from(jpg.data, "base64");
        if (bytes.length <= SHOT_MAX) break;
      }
      return { bytes, mime: "image/jpeg" };
    };

    return {
      async navigate(url) {
        const loaded = waitLoad(NAV_TIMEOUT_MS);
        const r = (await call("Page.navigate", { url })) as {
          errorText?: string;
        };
        if (r.errorText) return { ok: false, error: r.errorText };
        return (await loaded)
          ? { ok: true }
          : { ok: false, error: "timeout", timeout: true };
      },
      setViewport,
      screenshot: shot,
      async click(x, y) {
        await call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await call("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x,
          y,
          button: "left",
          clickCount: 1,
        });
        await call("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x,
          y,
          button: "left",
          clickCount: 1,
        });
        // A click that navigates: give it a moment to start loading
        await waitLoad(1500);
      },
      async insertText(text) {
        await call("Input.insertText", { text });
      },
      async press(key) {
        const k = KEYS[key];
        const base = {
          key,
          code: k.code,
          windowsVirtualKeyCode: k.vk,
          nativeVirtualKeyCode: k.vk,
        };
        await call("Input.dispatchKeyEvent", {
          type: k.text ? "keyDown" : "rawKeyDown",
          ...base,
          ...(k.text ? { text: k.text } : {}),
        });
        await call("Input.dispatchKeyEvent", { type: "keyUp", ...base });
        if (key === "Enter") await waitLoad(1500);
      },
      async scroll(dy, x, y) {
        await call("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x,
          y,
          deltaX: 0,
          deltaY: dy,
        });
      },
      async readText(max) {
        // A world of its own: the page's scripts can't change what reads it
        const world = (await call("Page.createIsolatedWorld", {
          frameId: mainFrame,
          worldName: "agentos-read",
        })) as { executionContextId: number };
        const r = (await call("Runtime.evaluate", {
          contextId: world.executionContextId,
          returnByValue: true,
          timeout: 5000,
          expression: `(() => { const b = document.body; const t = b ? b.innerText : ""; return { text: t.slice(0, ${max}), title: String(document.title || "").slice(0, 200), url: String(location.href) }; })()`,
        })) as {
          result?: { value?: { text: string; title: string; url: string } };
        };
        return r.result?.value ?? { text: "", title: "", url: "" };
      },
      async back() {
        const h = await history();
        if (h.currentIndex <= 0) return false;
        const loaded = waitLoad(NAV_TIMEOUT_MS);
        await call("Page.navigateToHistoryEntry", {
          entryId: h.entries[h.currentIndex - 1].id,
        });
        await loaded;
        return true;
      },
      async current() {
        const h = await history();
        const e = h.entries[h.currentIndex];
        return { url: e?.url ?? "about:blank", title: e?.title ?? "" };
      },
      async close() {
        try {
          await Promise.race([
            pipe.send("Browser.close"),
            new Promise((r) => setTimeout(r, 1500)),
          ]);
        } catch {}
        killGroup(child);
      },
      kill() {
        killGroup(child);
      },
    };
  },
};
