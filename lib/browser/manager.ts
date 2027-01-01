/**
 * Every chat's browser on this server: at most one page per chat, at most
 * BROWSERS_MAX at once, each in a throwaway profile folder of its own
 * (deleted when it closes), each behind its own egress proxy. A browser
 * closes when the chat closes it, the owner stops it, it sat unused for
 * BROWSER_IDLE_MS, it lived BROWSER_LIFETIME_MS, its chat is gone, the
 * owner's switch or Labs' flag went off, or the server stops. Calls to one
 * browser run one at a time. Everything outside (the browser itself, DNS,
 * the settings, which dev servers are the chat's) comes in as deps, so the
 * tests drive it with the fake. Server only.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BrowserDriver, PageDriver } from "./driver";
import { startEgress, type Egress, type Resolver } from "./egress";
import {
  checkResolved,
  checkUrl,
  fromPreviewLink,
  type PolicyContext,
  type UrlDecision,
} from "./policy";
import {
  activityLine,
  checkChatCall,
  checkOwnerCall,
  countBlocked,
  newPace,
  onPage,
  ownerRefusalText,
  pushActivity,
  refusalText,
  shortUrl,
  takePace,
  type ChatCall,
  type OwnerCall,
  type Pace,
} from "./rules";
import {
  ASKS_PER_CHAT,
  ASK_TTL_MS,
  BROWSERS_MAX,
  BROWSER_IDLE_MS,
  BROWSER_LIFETIME_MS,
  BROWSER_SWEEP_MS,
  FRAME_MIN_MS,
  PAGE_NOTE,
  READ_MAX,
  VIEWPORTS,
  browserStatus,
  type ActivityWho,
  type BrowserActivity,
  type BrowserAsk,
  type BrowserCode,
  type BrowserSettings,
  type BrowserView,
  type RecentAsk,
  type ViewportName,
} from "./types";
import type { Shot } from "./driver";

export interface ChatWho {
  sessionId: string;
  title: string;
  projectId: string | null;
}

export interface BrowserDeps {
  driver: BrowserDriver;
  resolve: Resolver;
  now: () => number;
  settings: () => BrowserSettings;
  /** Labs' flag is on here */
  labOn: () => boolean;
  /** Loopback ports the chat's own project's (or its own) servers use */
  ports: (who: ChatWho) => Promise<Set<number>>;
  refusedPort: (port: number) => boolean;
  preview: () => { origin: string | null; subdomainBase: string | null };
  /** Where throwaway profiles go: <home>/browser/profiles */
  home: string;
  /** The chat is still there */
  sessionAlive: (sessionId: string) => boolean;
  noteRecent: (ask: RecentAsk) => void;
  allowAlways: (host: string, projectId: string | null) => void;
  /**
   * The owner can be asked about a new site here. Absent: yes. A linked
   * machine's browser can't ask (the owner watches the server), so there
   * a site that would be asked about, or a private one, is plainly refused
   */
  asks?: () => boolean;
}

export interface Answer {
  status: number;
  body: Record<string, unknown>;
}

interface Entry {
  who: ChatWho;
  page: PageDriver | null;
  egress: Egress | null;
  profileDir: string;
  viewport: ViewportName;
  since: number;
  last: number;
  url: string | null;
  pageTitle: string | null;
  asks: BrowserAsk[];
  declined: Set<string>;
  once: Set<string>;
  activity: BrowserActivity[];
  blocked: { host: string; count: number }[];
  owner: boolean;
  ownPorts: Set<number>;
  portsAt: number;
  frame: (Shot & { at: number }) | null;
  queue: Promise<unknown>;
  closing: boolean;
}

const refuse = (
  code: BrowserCode,
  p: { host?: string; most?: number; text?: string } = {}
): Answer => ({
  status: browserStatus(code),
  body: {
    error: p.text ?? refusalText(code, p),
    code,
    ...(p.host ? { host: p.host } : {}),
  },
});

const done = (body: Record<string, unknown>): Answer => ({
  status: 200,
  body: { ok: true, ...body, note: PAGE_NOTE },
});

const PORTS_FRESH_MS = 3000;

/** The owner's own input, for the list (what they typed is never kept) */
export function ownerWords(call: OwnerCall): string {
  switch (call.op) {
    case "click":
      return "You clicked";
    case "type":
      return "You typed";
    case "key":
      return `You pressed ${call.key}`;
    case "scroll":
      return `You scrolled ${call.direction}`;
    case "back":
      return "You went back";
    case "open":
      return "You opened";
    default:
      return activityLine(call).text;
  }
}

export class BrowserHub {
  private entries = new Map<string, Entry>();
  private paces = new Map<string, Pace>();
  private ended = new Map<
    string,
    { why: string; at: number; activity: BrowserActivity[] }
  >();
  private timer: ReturnType<typeof setInterval> | null = null;
  private swept = false;

  constructor(private readonly deps: BrowserDeps) {}

  get count(): number {
    return this.entries.size;
  }

  openSessions(): { sessionId: string; title: string; url: string | null }[] {
    return [...this.entries.values()].map((e) => ({
      sessionId: e.who.sessionId,
      title: e.who.title,
      url: e.url,
    }));
  }

  // ---------- policy ----------

  private context(e: Entry): PolicyContext {
    return {
      ownPorts: e.ownPorts,
      refusedPort: this.deps.refusedPort,
      allow: this.deps.settings().allow,
      projectId: e.who.projectId,
      once: e.once,
    };
  }

  private decide(e: Entry, url: string): UrlDecision {
    return checkUrl(url, this.context(e));
  }

  private note(e: Entry, who: ActivityWho, text: string, detail?: string) {
    e.activity = pushActivity(e.activity, {
      at: this.deps.now(),
      who,
      text,
      ...(detail ? { detail } : {}),
    });
  }

  /** A site the owner hasn't allowed: one ask per host, a few per chat */
  private ask(e: Entry, host: string, url: string): void {
    this.expireAsks(e);
    if (e.declined.has(host)) return;
    if (e.asks.some((a) => a.host === host)) return;
    if (e.asks.length >= ASKS_PER_CHAT) return;
    e.asks.push({
      id: `ask_${crypto.randomBytes(6).toString("hex")}`,
      host,
      url: shortUrl(url, 120),
      from: e.url ? shortUrl(e.url, 80) : null,
      at: this.deps.now(),
    });
    this.note(e, "server", `Asked you to open ${host}`, "Waiting for you");
  }

  private expireAsks(e: Entry) {
    const now = this.deps.now();
    const old = e.asks.filter((a) => now - a.at >= ASK_TTL_MS);
    if (!old.length) return;
    e.asks = e.asks.filter((a) => now - a.at < ASK_TTL_MS);
    for (const a of old) {
      this.note(e, "server", `No answer for ${a.host}, so it stopped asking`);
      this.deps.noteRecent({
        host: a.host,
        sessionId: e.who.sessionId,
        title: e.who.title,
        answer: "timeout",
        at: now,
      });
    }
  }

  /** The page's own request, before it goes (sync: Fetch waits on it) */
  private guard(e: Entry, url: string, mainFrame: boolean): boolean {
    let d: UrlDecision;
    try {
      d = this.decide(e, url);
    } catch {
      return false;
    }
    if (d.ok) return true;
    // data:, blob: and the like never reach Fetch; anything else odd stops
    if (d.host) e.blocked = countBlocked(e.blocked, d.host);
    if (mainFrame && d.code === "asked" && d.host && this.canAsk())
      this.ask(e, d.host, url);
    else if (mainFrame)
      this.note(e, "server", "Stopped the page going to", shortUrl(url));
    return false;
  }

  private canAsk(): boolean {
    try {
      return this.deps.asks?.() !== false;
    } catch {
      return false;
    }
  }

  private async refreshPorts(e: Entry, force = false) {
    const now = this.deps.now();
    if (!force && now - e.portsAt < PORTS_FRESH_MS) return;
    try {
      e.ownPorts = await this.deps.ports(e.who);
      e.portsAt = now;
    } catch {
      // keep what it had
    }
  }

  // ---------- life ----------

  private startSweep() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweep(), BROWSER_SWEEP_MS);
    this.timer.unref?.();
  }

  /** Closes what should close; stops looking when nothing is open */
  async sweep(): Promise<void> {
    const now = this.deps.now();
    let on = false;
    try {
      on = this.deps.labOn() && this.deps.settings().on;
    } catch {}
    for (const e of [...this.entries.values()]) {
      this.expireAsks(e);
      let why: string | null = null;
      if (!on) why = "Chats' browser was turned off";
      else if (!this.deps.sessionAlive(e.who.sessionId)) why = "The chat ended";
      else if (now - e.since >= BROWSER_LIFETIME_MS)
        why = "Closed after an hour, the longest one stays open";
      else if (now - e.last >= BROWSER_IDLE_MS)
        why = "Closed after 10 minutes with nothing done";
      if (why) await this.close(e.who.sessionId, why);
    }
    if (this.entries.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private profilesRoot() {
    return path.join(this.deps.home, "browser", "profiles");
  }

  /** Profiles left by a server that stopped without closing them */
  private sweepProfiles() {
    if (this.swept) return;
    this.swept = true;
    try {
      const root = this.profilesRoot();
      const live = new Set(
        [...this.entries.values()].map((e) => path.basename(e.profileDir))
      );
      for (const d of fs.readdirSync(root))
        if (!live.has(d))
          fs.rmSync(path.join(root, d), { recursive: true, force: true });
    } catch {}
  }

  private async launch(
    who: ChatWho,
    viewport: ViewportName
  ): Promise<Entry | Answer> {
    const s = this.deps.settings();
    if (this.deps.driver.kind === "chrome" && !s.chromePath)
      return refuse("no_engine");
    if (this.entries.size >= BROWSERS_MAX)
      return refuse("most", { most: BROWSERS_MAX });
    const root = this.profilesRoot();
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    this.sweepProfiles();
    const profileDir = path.join(
      root,
      `${who.sessionId.slice(0, 40)}-${crypto.randomBytes(4).toString("hex")}`
    );
    fs.mkdirSync(profileDir, { mode: 0o700 });
    const now = this.deps.now();
    const e: Entry = {
      who,
      page: null,
      egress: null,
      profileDir,
      viewport,
      since: now,
      last: now,
      url: null,
      pageTitle: null,
      asks: [],
      declined: new Set(),
      once: new Set(),
      activity: [],
      blocked: [],
      owner: false,
      ownPorts: new Set(),
      portsAt: 0,
      frame: null,
      queue: Promise.resolve(),
      closing: false,
    };
    // Held from here, so two calls can't both start one
    this.entries.set(who.sessionId, e);
    this.ended.delete(who.sessionId);
    try {
      await this.refreshPorts(e, true);
      e.egress = await startEgress({
        decide: (url) => this.decide(e, url),
        resolve: this.deps.resolve,
        onBlocked: (host) => {
          if (host) e.blocked = countBlocked(e.blocked, host);
        },
      });
      e.page = await this.deps.driver.launch({
        executable: s.chromePath ?? "",
        noSandbox: s.noSandbox,
        profileDir,
        proxyPort: e.egress.port,
        viewport,
        guard: (r) => this.guard(e, r.url, r.mainFrame),
        onNote: (text) => this.note(e, "server", text),
        onEnded: (why) => {
          if (!e.closing) void this.close(who.sessionId, why);
        },
      });
      // Stopped while it was starting: nothing of it may stay behind
      if (e.closing) {
        e.page.kill();
        e.egress.close();
        fs.rmSync(profileDir, { recursive: true, force: true });
        return refuse("not_open", { text: "The browser was stopped." });
      }
    } catch (error) {
      if (e.closing) {
        e.egress?.close();
        return refuse("not_open", { text: "The browser was stopped." });
      }
      await this.close(who.sessionId, "The browser didn't start");
      const text = error instanceof Error ? error.message : "";
      return refuse("engine_failed", {
        text: text
          ? `The browser didn't start: ${text.slice(0, 200)}`
          : undefined,
      });
    }
    this.startSweep();
    return e;
  }

  /** Closes one chat's browser and deletes its profile */
  async close(sessionId: string, why: string): Promise<boolean> {
    const e = this.entries.get(sessionId);
    if (!e) return false;
    e.closing = true;
    this.entries.delete(sessionId);
    this.note(e, "server", why);
    this.ended.set(sessionId, {
      why,
      at: this.deps.now(),
      activity: e.activity,
    });
    if (this.ended.size > 20) {
      const first = this.ended.keys().next().value;
      if (first !== undefined) this.ended.delete(first);
    }
    try {
      await e.page?.close();
    } catch {}
    try {
      e.egress?.close();
    } catch {}
    try {
      fs.rmSync(e.profileDir, { recursive: true, force: true });
    } catch {}
    return true;
  }

  async closeAll(why: string): Promise<void> {
    for (const id of [...this.entries.keys()]) await this.close(id, why);
  }

  /** The server is going away: kill at once, delete the profiles */
  killAllNow(): void {
    for (const e of this.entries.values()) {
      e.closing = true;
      try {
        e.page?.kill();
      } catch {}
      try {
        e.egress?.close();
      } catch {}
      try {
        fs.rmSync(e.profileDir, { recursive: true, force: true });
      } catch {}
    }
    this.entries.clear();
  }

  /** One call at a time per browser */
  private run<T>(e: Entry, fn: () => Promise<T>): Promise<T> {
    const next = e.queue.then(fn, fn);
    e.queue = next.catch(() => {});
    return next;
  }

  private async where(e: Entry) {
    if (!e.page) return;
    try {
      const c = await e.page.current();
      // Only web pages may stay on screen
      if (!/^(https?:|about:blank$)/.test(c.url)) {
        await e.page.navigate("about:blank");
        this.note(e, "server", "Left a page the browser doesn't show");
        e.url = "about:blank";
        e.pageTitle = "";
        return;
      }
      e.url = c.url;
      e.pageTitle = c.title.slice(0, 200);
    } catch {}
  }

  // ---------- a chat's calls ----------

  async chatCall(who: ChatWho, body: unknown): Promise<Answer> {
    if (!this.deps.labOn()) return refuse("not_found");
    if (!this.deps.settings().on) return refuse("chats_off");
    const checked = checkChatCall(body);
    if (!checked.ok) return refuse(checked.code);
    const call = checked.call;
    const now = this.deps.now();
    const pace = takePace(
      this.paces.get(who.sessionId) ?? newPace(),
      call.op,
      now
    );
    if (!pace.ok) return refuse(pace.code);
    this.paces.set(who.sessionId, pace.pace);
    if (this.paces.size > 200) {
      const first = this.paces.keys().next().value;
      if (first !== undefined && first !== who.sessionId)
        this.paces.delete(first);
    }

    let e = this.entries.get(who.sessionId);
    if (call.op === "close") {
      if (!e) return done({ closed: false, text: "No browser was open." });
      if (e.owner) return refuse("owner_driving");
      this.note(e, "chat", "Closed the browser");
      await this.close(who.sessionId, "The chat closed it");
      return done({ closed: true });
    }
    if (!e && call.op !== "open") return refuse("not_open");
    if (e?.owner) return refuse("owner_driving");
    if (e) e.who = { ...e.who, title: who.title };

    if (call.op === "open") return this.open(who, e ?? null, call);
    return this.run(e!, () => this.drive(e!, call));
  }

  private async open(
    who: ChatWho,
    existing: Entry | null,
    call: Extract<ChatCall, { op: "open" }>
  ): Promise<Answer> {
    const url = fromPreviewLink(call.url, this.deps.preview()) ?? call.url;
    // The decision before a browser starts: a placeholder entry's policy
    const probe: Entry =
      existing ??
      ({
        who,
        once: new Set<string>(),
        ownPorts: new Set<number>(),
        portsAt: 0,
      } as unknown as Entry);
    await this.refreshPorts(probe, !existing);
    const d = this.decide(probe, url);
    if (!d.ok) {
      if ((d.code === "asked" || d.code === "private") && !this.canAsk()) {
        if (existing)
          this.note(existing, "chat", "Was stopped going to", shortUrl(url));
        return refuse("not_here", { host: d.host });
      }
      if (d.code === "asked" && d.host) {
        if (existing?.declined.has(d.host))
          return refuse("declined", { host: d.host });
        if (!existing) {
          // Nothing open yet: open a blank browser so the ask has a place
          const made = await this.launch(who, call.viewport ?? "phone");
          if ("status" in made) return made;
          this.ask(made, d.host, url);
          return refuse("asked", { host: d.host });
        }
        this.ask(existing, d.host, url);
        return refuse("asked", { host: d.host });
      }
      if (existing)
        this.note(existing, "chat", "Was stopped going to", shortUrl(url));
      return refuse(d.code, { host: d.host });
    }
    const r = await this.resolved(d);
    if (r === "unresolved") return refuse("nav_failed", { host: d.host });
    if (r) {
      if (existing)
        this.note(existing, "chat", "Was stopped going to", shortUrl(url));
      return refuse(r, { host: d.host });
    }

    let e = existing;
    if (!e) {
      const made = await this.launch(who, call.viewport ?? "phone");
      if ("status" in made) return made;
      e = made;
    }
    const entry = e;
    return this.run(entry, async () => {
      if (!entry.page) return refuse("not_open");
      if (call.viewport && call.viewport !== entry.viewport) {
        await entry.page.setViewport(call.viewport);
        entry.viewport = call.viewport;
      }
      entry.last = this.deps.now();
      const asksBefore = entry.asks.length;
      const nav = await entry.page.navigate(d.url);
      await this.where(entry);
      if (!nav.ok && !nav.timeout) {
        // A redirect (or the page itself) went somewhere not allowed
        const asked = entry.asks.length > asksBefore;
        this.note(entry, "chat", "Couldn't open", shortUrl(d.url));
        if (asked) {
          const a = entry.asks[entry.asks.length - 1];
          return refuse("asked", { host: a.host });
        }
        return refuse(
          /BLOCKED_BY_CLIENT|ERR_TUNNEL|ERR_PROXY/i.test(nav.error)
            ? "blocked_address"
            : "nav_failed",
          { host: d.host }
        );
      }
      this.note(entry, "chat", "Opened", shortUrl(entry.url ?? d.url));
      const v = VIEWPORTS[entry.viewport];
      return done({
        url: entry.url,
        title: entry.pageTitle,
        loaded: nav.ok,
        points: { w: v.w, h: v.h },
        viewport: entry.viewport,
      });
    });
  }

  /**
   * What DNS gives for an address checkUrl let through: null when fine,
   * "unresolved" when DNS itself failed
   */
  private async resolved(
    d: Extract<UrlDecision, { ok: true }>
  ): Promise<"unresolved" | "nav_failed" | "blocked_address" | null> {
    let addresses: string[];
    try {
      addresses = await this.deps.resolve(d.host);
    } catch {
      return "unresolved";
    }
    const r = checkResolved(d, addresses);
    if (r.ok) return null;
    return r.code === "nav_failed" ? "nav_failed" : "blocked_address";
  }

  private async drive(e: Entry, call: ChatCall): Promise<Answer> {
    const page = e.page;
    if (!page) return refuse("not_open");
    e.last = this.deps.now();
    await this.refreshPorts(e);
    const v = VIEWPORTS[e.viewport];
    const line = (extra: { url?: string | null; chars?: number } = {}) => {
      const l = activityLine(call, extra);
      this.note(e, "chat", l.text, l.detail);
    };
    try {
      switch (call.op) {
        case "screenshot": {
          const shot = await page.screenshot();
          e.frame = { ...shot, at: this.deps.now() };
          await this.where(e);
          line({ url: e.url });
          return done({
            image: shot.bytes.toString("base64"),
            mime: shot.mime,
            points: { w: v.w, h: v.h },
            url: e.url,
            title: e.pageTitle,
          });
        }
        case "click": {
          if (!onPage(call.x, call.y, e.viewport)) return refuse("off_screen");
          await page.click(call.x, call.y);
          await this.where(e);
          line();
          return done({ url: e.url, title: e.pageTitle, ...this.waiting(e) });
        }
        case "type": {
          if (call.text) await page.insertText(call.text);
          if (call.key) await page.press(call.key);
          await this.where(e);
          line();
          return done({ url: e.url, ...this.waiting(e) });
        }
        case "scroll": {
          await page.scroll(
            call.direction === "down" ? call.amount : -call.amount,
            call.x ?? Math.round(v.w / 2),
            call.y ?? Math.round(v.h / 2)
          );
          line();
          return done({ url: e.url });
        }
        case "read": {
          const r = await page.readText(READ_MAX);
          await this.where(e);
          line({ chars: r.text.length });
          return done({
            url: e.url,
            title: r.title,
            text: r.text,
            truncated: r.text.length >= READ_MAX,
          });
        }
        case "back": {
          const moved = await page.back();
          await this.where(e);
          if (!moved) return done({ moved: false, url: e.url });
          line({ url: e.url });
          return done({ moved: true, url: e.url, ...this.waiting(e) });
        }
        default:
          return refuse("bad_request");
      }
    } catch (error) {
      console.error("[browser]", call.op, error);
      if (!this.entries.has(e.who.sessionId)) return refuse("not_open");
      return refuse("failed");
    }
  }

  /** After a click or key: a new site it stopped at, for the chat to know */
  private waiting(e: Entry): Record<string, unknown> {
    if (!e.asks.length) return {};
    const a = e.asks[e.asks.length - 1];
    return {
      asked: a.host,
      text: refusalText("asked", { host: a.host }),
    };
  }

  // ---------- the owner's ---------

  async ownerCall(sessionId: string, body: unknown): Promise<Answer> {
    const checked = checkOwnerCall(body);
    if (!checked.ok) {
      const address = (body as { op?: unknown } | null)?.op === "open";
      return refuse(checked.code, {
        text: address ? ownerRefusalText(checked.code) : undefined,
      });
    }
    const call = checked.call;
    const e = this.entries.get(sessionId);
    if (!e)
      return refuse("not_open", { text: "No browser is open for this chat." });
    if (call.op === "stop") {
      await this.close(sessionId, "You stopped it");
      return { status: 200, body: { ok: true } };
    }
    if (call.op === "answer") return this.answer(e, call);
    if (call.op === "takeover" || call.op === "handback") {
      e.owner = call.op === "takeover";
      this.note(e, "owner", activityLine(call).text);
      return { status: 200, body: { ok: true, owner: e.owner } };
    }
    // Input from the owner's own screen: it takes over by itself
    if (!e.owner) {
      e.owner = true;
      this.note(e, "owner", "You took over");
    }
    if (call.op === "open")
      return this.run(e, () => this.ownerOpen(e, call.url));
    return this.run(e, () => this.ownerDrive(e, call));
  }

  /**
   * The owner's own address while they drive: it opens only what the
   * chat's own open would without asking (the chat's dev servers, the
   * owner's allowed sites, a site allowed once for this chat), by the same
   * rules; anything else is refused in words, never asked about or allowed
   */
  private async ownerOpen(e: Entry, raw: string): Promise<Answer> {
    const page = e.page;
    if (!page) return refuse("not_open");
    const url = fromPreviewLink(raw, this.deps.preview()) ?? raw;
    const no = (code: BrowserCode, host?: string): Answer => {
      this.note(e, "owner", "You were stopped going to", shortUrl(url));
      return refuse(code === "asked" ? "not_listed" : code, {
        host,
        text: ownerRefusalText(code, { host, asks: this.canAsk() }),
      });
    };
    await this.refreshPorts(e, true);
    const d = this.decide(e, url);
    if (!d.ok) return no(d.code, d.host);
    const r = await this.resolved(d);
    if (r) return no(r === "unresolved" ? "nav_failed" : r, d.host);
    e.last = this.deps.now();
    let nav: Awaited<ReturnType<PageDriver["navigate"]>>;
    try {
      nav = await page.navigate(d.url);
    } catch {
      return refuse("failed", { text: ownerRefusalText("failed") });
    }
    e.frame = null;
    await this.where(e);
    if (!nav.ok && !nav.timeout) {
      this.note(e, "owner", "Couldn't open", shortUrl(d.url));
      return refuse("nav_failed", { host: d.host });
    }
    this.note(
      e,
      "owner",
      ownerWords({ op: "open", url: d.url }),
      shortUrl(e.url ?? d.url)
    );
    return { status: 200, body: { ok: true, url: e.url } };
  }

  private async ownerDrive(e: Entry, call: OwnerCall): Promise<Answer> {
    const page = e.page;
    if (!page) return refuse("not_open");
    const v = VIEWPORTS[e.viewport];
    try {
      switch (call.op) {
        case "click":
          if (!onPage(call.x, call.y, e.viewport)) return refuse("off_screen");
          await page.click(call.x, call.y);
          break;
        case "type":
          await page.insertText(call.text);
          break;
        case "key":
          await page.press(call.key);
          break;
        case "scroll":
          await page.scroll(
            call.direction === "down" ? 600 : -600,
            Math.round(v.w / 2),
            Math.round(v.h / 2)
          );
          break;
        case "back":
          await page.back();
          break;
        default:
          return refuse("bad_request");
      }
    } catch {
      return refuse("failed");
    }
    e.last = this.deps.now();
    e.frame = null;
    await this.where(e);
    // The owner's typing is never written down, only that they typed
    this.note(e, "owner", ownerWords(call));
    return { status: 200, body: { ok: true, url: e.url } };
  }

  private answer(e: Entry, call: Extract<OwnerCall, { op: "answer" }>): Answer {
    this.expireAsks(e);
    const a = e.asks.find((x) => x.id === call.ask);
    if (!a)
      return refuse("not_open", {
        text: "That question isn't open any more.",
      });
    e.asks = e.asks.filter((x) => x.id !== call.ask);
    if (call.choice === "once") e.once.add(a.host);
    else if (call.choice === "always") {
      // For this chat at once, and on the owner's list when it has room
      e.once.add(a.host);
      this.deps.allowAlways(a.host, e.who.projectId);
    } else e.declined.add(a.host);
    this.note(e, "owner", activityLine(call).text, a.host);
    this.deps.noteRecent({
      host: a.host,
      sessionId: e.who.sessionId,
      title: e.who.title,
      answer: call.choice,
      at: this.deps.now(),
    });
    return { status: 200, body: { ok: true } };
  }

  // ---------- what the owner sees ----------

  view(sessionId: string, title: string): BrowserView {
    const e = this.entries.get(sessionId);
    if (!e) {
      const ended = this.ended.get(sessionId);
      return {
        open: false,
        sessionId,
        title,
        state: "closed",
        url: null,
        pageTitle: null,
        viewport: "phone",
        since: null,
        last: null,
        asks: [],
        activity: ended?.activity ?? [],
        blocked: [],
        once: [],
        ended: ended?.why ?? null,
      };
    }
    this.expireAsks(e);
    return {
      open: true,
      sessionId,
      title: e.who.title,
      state: !e.page
        ? "loading"
        : e.owner
          ? "owner"
          : e.asks.length
            ? "waiting"
            : "driving",
      url: e.url,
      pageTitle: e.pageTitle,
      viewport: e.viewport,
      since: e.since,
      last: e.last,
      asks: [...e.asks],
      activity: [...e.activity],
      blocked: [...e.blocked],
      once: [...e.once],
      ended: null,
    };
  }

  /** A picture for the owner's panel: fresh, at most every FRAME_MIN_MS */
  async frame(sessionId: string): Promise<Shot | null> {
    const e = this.entries.get(sessionId);
    if (!e?.page) return null;
    const now = this.deps.now();
    if (e.frame && now - e.frame.at < FRAME_MIN_MS) return e.frame;
    return this.run(e, async () => {
      if (!e.page) return null;
      if (e.frame && this.deps.now() - e.frame.at < FRAME_MIN_MS)
        return e.frame;
      try {
        const shot = await e.page.screenshot();
        e.frame = { ...shot, at: this.deps.now() };
        return shot;
      } catch {
        return e.frame;
      }
    });
  }
}
