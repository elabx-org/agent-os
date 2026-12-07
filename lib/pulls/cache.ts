/**
 * The pull request reader's memory: short-lived answers, a cap on how many
 * gh programs run at once, and one promise shared by callers that ask for
 * the same thing at the same time. In memory on globalThis only (the route
 * bundles share one process), dropped on restart and when the flag is
 * found off. Server only, but nothing here imports the server.
 */

import { slugKey, type WriteRecord } from "./types";

export type Clock = () => number;

/** A map whose entries expire, keeping at most `max` (least recently used goes) */
export class TtlCache<V> {
  private entries = new Map<string, { value: V; at: number; ttl: number }>();

  constructor(
    private readonly max: number,
    private readonly clock: Clock = Date.now
  ) {}

  /** The entry and its age, when it hasn't expired */
  peek(key: string): { value: V; age: number } | null {
    const e = this.entries.get(key);
    if (!e) return null;
    const age = this.clock() - e.at;
    if (age >= e.ttl) {
      this.entries.delete(key);
      return null;
    }
    // Most recently used goes to the end
    this.entries.delete(key);
    this.entries.set(key, e);
    return { value: e.value, age };
  }

  get(key: string): V | undefined {
    return this.peek(key)?.value;
  }

  set(key: string, value: V, ttl: number): void {
    this.entries.delete(key);
    this.entries.set(key, { value, at: this.clock(), ttl });
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  /** Drops every entry whose key starts with `prefix` */
  deletePrefix(prefix: string): void {
    for (const key of [...this.entries.keys()])
      if (key.startsWith(prefix)) this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

/** At most `limit` tasks at once; the rest wait their turn */
export class Semaphore {
  private active = 0;
  private waiting: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active++;
    }
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      // The slot passes straight to the next one waiting
      if (next) next();
      else this.active--;
    }
  }

  get running(): number {
    return this.active;
  }
}

/** Callers asking for one key while it is being read share one promise */
export class Inflight {
  private pending = new Map<string, Promise<unknown>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const known = this.pending.get(key);
    if (known) return known as Promise<T>;
    const p = task().finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }

  clear(): void {
    this.pending.clear();
  }
}

/** How long each answer is kept (ms) */
export const TTL = {
  viewerOk: 10 * 60_000,
  viewerProblem: 30_000,
  list: 60_000,
  /** Refresh reads again only when the list is older than this */
  freshGap: 15_000,
  repos: 60_000,
  sessionSlug: 60_000,
  /** A folder's repository doesn't change */
  commonDir: 10 * 60_000,
  view: 60_000,
  threads: 60_000,
  diff: 5 * 60_000,
  check: 5 * 60_000,
  /** What the owner did from AgentOS, shown under the pull request */
  writes: 24 * 60 * 60_000,
  /** A linked machine's answer about its repositories and chats */
  machineOk: 60_000,
  machineProblem: 15_000,
  /** A machine's last answer is still used, while it is asked again */
  machineKeep: 10 * 60_000,
} as const;

/** At most this many gh programs at a time */
export const GH_PARALLEL = 3;

/** At most this many git programs at a time (remotes and common dirs) */
export const GIT_PARALLEL = 4;

export interface LastCounts {
  needYou: number;
  review: number;
  failing: number;
  at: number;
}

export interface PullsMemory {
  viewer: TtlCache<unknown>;
  lists: TtlCache<unknown>;
  repos: TtlCache<unknown>;
  sessionSlugs: TtlCache<string | null>;
  views: TtlCache<unknown>;
  threads: TtlCache<unknown>;
  diffs: TtlCache<unknown>;
  checks: TtlCache<unknown>;
  inflight: Inflight;
  gh: Semaphore;
  git: Semaphore;
  counts: LastCounts | null;
  /** Approvals and merges sent from AgentOS, by `${slugKey}#${n}` */
  writes: TtlCache<WriteRecord[]>;
  /** A write is running (one at a time) */
  writing: boolean;
  /** When the recent writes were sent */
  writeTimes: number[];
  /** When the recent replies, resolves and reopens were sent */
  threadTimes: number[];
  /** Linked machines' answers (lib/pulls/machines.ts), by machine id */
  machineWords: TtlCache<unknown>;
}

export function newMemory(clock: Clock = Date.now): PullsMemory {
  return {
    viewer: new TtlCache(1, clock),
    lists: new TtlCache(40, clock),
    repos: new TtlCache(1, clock),
    sessionSlugs: new TtlCache(500, clock),
    views: new TtlCache(50, clock),
    threads: new TtlCache(50, clock),
    diffs: new TtlCache(10, clock),
    checks: new TtlCache(50, clock),
    inflight: new Inflight(),
    gh: new Semaphore(GH_PARALLEL),
    git: new Semaphore(GIT_PARALLEL),
    counts: null,
    writes: new TtlCache(200, clock),
    writing: false,
    writeTimes: [],
    threadTimes: [],
    machineWords: new TtlCache(20, clock),
  };
}

const globalForPulls = globalThis as typeof globalThis & {
  __agentosPulls?: PullsMemory;
};

export function memory(): PullsMemory {
  globalForPulls.__agentosPulls ??= newMemory();
  return globalForPulls.__agentosPulls;
}

/** Forget everything (the flag was found off, or a test starts over) */
export function resetPulls(clock?: Clock): void {
  if (!globalForPulls.__agentosPulls && !clock) return;
  globalForPulls.__agentosPulls = clock ? newMemory(clock) : undefined;
}

/** At most this many records are kept per pull request */
export const RECORDS_PER_PULL = 5;

const pullKey = (slug: string, n: number) => `${slugKey(slug)}#${n}`;

/** What the owner did to one pull request from AgentOS, newest first */
export function writeRecords(slug: string, n: number): WriteRecord[] {
  return memory().writes.get(pullKey(slug, n)) ?? [];
}

export function addWriteRecord(
  slug: string,
  n: number,
  record: WriteRecord
): void {
  const mem = memory();
  const key = pullKey(slug, n);
  const list = [record, ...(mem.writes.get(key) ?? [])].slice(
    0,
    RECORDS_PER_PULL
  );
  mem.writes.set(key, list, TTL.writes);
}

/** After a write (or one whose outcome is unknown): read it all again */
export function dropAfterWrite(slug: string, n: number): void {
  const mem = memory();
  const key = slugKey(slug);
  const pull = pullKey(slug, n);
  mem.lists.delete(key);
  mem.views.delete(pull);
  mem.threads.delete(pull);
  mem.diffs.deletePrefix(`${pull}@`);
  mem.checks.deletePrefix(`${pull}@`);
  mem.counts = null;
}
