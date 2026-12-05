/**
 * Labs' Usage: tables usage_hourly and usage_files (migration 87). Only
 * counts, model ids, folders and chat ids are written; never a chat's
 * text. Server only.
 */

import Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import type { Counted, FileState, HourRow, ScanStore } from "./scan";

interface FileRow {
  path: string;
  size: number;
  mtime: number;
  offset: number;
}

interface HourDbRow {
  hour: number;
  cwd: string;
  model: string;
  chat: string;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cache_write_1h: number;
  messages: number;
}

function recentOf(text: string): Counted[] {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? (value as Counted[]) : [];
  } catch {
    return [];
  }
}

export interface UsageStore extends ScanStore {
  /** Hourly rows from this hour (ms) on */
  rowsSince(from: number): HourRow[];
  /** Forget everything read: the next passes read every file again */
  clear(): void;
}

// On globalThis: server.ts and Next's bundle load separate copies
const shared = globalThis as unknown as {
  __agentosUsageDb?: Database.Database;
};

/**
 * Usage's own connection to the same database file, so its many small
 * writes don't each wait for the disk: synchronous = NORMAL (in WAL mode a
 * commit is then written, not flushed to disk; a crash can lose the last
 * ones, and as a file's offset is written with its totals, those lines
 * are simply read again) and no checkpoints of its own (the app's
 * connection does them). The scan runs in the server's main process, and
 * a flush on this host can take over 100 ms
 */
export function usageDb(): Database.Database {
  if (shared.__agentosUsageDb?.open) return shared.__agentosUsageDb;
  const main = getDb();
  if (!main.name || main.memory) return main;
  const db = new Database(main.name, { timeout: 10000 });
  db.pragma("busy_timeout = 10000");
  db.pragma("synchronous = NORMAL");
  db.pragma("wal_autocheckpoint = 0");
  shared.__agentosUsageDb = db;
  return db;
}

export function usageStore(db: Database.Database = usageDb()): UsageStore {
  return {
    files() {
      const rows = db
        .prepare(`SELECT path, size, mtime, offset FROM usage_files`)
        .all() as FileRow[];
      return new Map(
        rows.map((r) => [
          r.path,
          {
            path: r.path,
            size: r.size,
            mtime: r.mtime,
            offset: r.offset,
            recent: [],
          } satisfies FileState,
        ])
      );
    },

    recent(path) {
      const row = db
        .prepare(`SELECT recent FROM usage_files WHERE path = ?`)
        .get(path) as { recent: string } | undefined;
      return row ? recentOf(row.recent) : [];
    },

    commit(rows, files, gone, now) {
      const add = db.prepare(`
        INSERT INTO usage_hourly (hour, cwd, model, chat, input, output,
          cache_read, cache_write, cache_write_1h, messages)
        VALUES (@hour, @cwd, @model, @chat, @input, @output, @cacheRead,
          @cacheWrite, @cacheWrite1h, @messages)
        ON CONFLICT (hour, cwd, model, chat) DO UPDATE SET
          input = input + excluded.input,
          output = output + excluded.output,
          cache_read = cache_read + excluded.cache_read,
          cache_write = cache_write + excluded.cache_write,
          cache_write_1h = cache_write_1h + excluded.cache_write_1h,
          messages = messages + excluded.messages
      `);
      const keep = db.prepare(`
        INSERT INTO usage_files (path, size, mtime, offset, recent, seen_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (path) DO UPDATE SET size = excluded.size,
          mtime = excluded.mtime, offset = excluded.offset,
          recent = excluded.recent, seen_at = excluded.seen_at
      `);
      const drop = db.prepare(`DELETE FROM usage_files WHERE path = ?`);
      db.transaction(() => {
        for (const r of rows) add.run(r);
        for (const f of files)
          keep.run(
            f.path,
            f.size,
            f.mtime,
            f.offset,
            JSON.stringify(f.recent),
            now
          );
        for (const p of gone) drop.run(p);
      })();
    },

    rowsSince(from) {
      const rows = db
        .prepare(
          `SELECT hour, cwd, model, chat, input, output, cache_read,
             cache_write, cache_write_1h, messages
           FROM usage_hourly WHERE hour >= ?`
        )
        .all(from) as HourDbRow[];
      return rows.map((r) => ({
        hour: r.hour,
        cwd: r.cwd,
        model: r.model,
        chat: r.chat,
        input: r.input,
        output: r.output,
        cacheRead: r.cache_read,
        cacheWrite: r.cache_write,
        cacheWrite1h: r.cache_write_1h,
        messages: r.messages,
      }));
    },

    clear() {
      db.exec(`DELETE FROM usage_hourly; DELETE FROM usage_files;`);
    },
  };
}

/** Drops hourly rows older than this (ms) */
export function pruneUsage(before: number, db: Database.Database = usageDb()) {
  db.prepare(`DELETE FROM usage_hourly WHERE hour < ?`).run(before);
}
