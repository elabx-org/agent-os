/**
 * The hub's side of kept files: the user's page downloads one through the
 * hub, streamed from the machine that kept it over the link in 1 MiB
 * ranges (never stored on the hub, at most one range in memory per
 * download), checked against the size and hash the machine reported, and
 * removes a run's kept files at once. A download is a navigation, which
 * can't carry the user's fresh proof: the page first asks for a ticket
 * (POST, with the proof), then navigates to it; a ticket is single-use and
 * good for a minute. Hub only. Server only.
 */

import { createHash, randomBytes } from "crypto";
import { caller } from "../jobs/hub";
import { jobRow, updateJob } from "../jobs/store";
import { linkHub, machinesOn } from "../link/server";
import { CommandRefused, commandView } from "./hub";
import {
  KEEP_CHUNK,
  KEPT_PICTURE_MAX,
  isKeptFile,
  isKeptPicture,
  keptName,
  keptView,
  parseKeep,
  parseKept,
  type KeptFile,
  type KeptRecord,
  type KeptView,
} from "./keep";
import { readKeptRange, removeKept } from "./kept-store";
import { CMD_ID, HERE, type CommandRun } from "./types";
import { sniffImage, type ImageType } from "../tool-images";

/** A kept item's number: 0 to 9 (lib/commands/keep.ts KEPT_ITEMS_MAX) */
export const KEPT_N = /^[0-9]$/;
export const TICKET = /^[A-Za-z0-9_-]{43}$/;
const TICKET_MS = 60_000;
const TICKETS_MAX = 20;
/** Downloads going at once through this server */
export const DOWNLOADS_MAX = 2;

interface Ticket {
  id: string;
  n: number;
  exp: number;
}

const shared = globalThis as typeof globalThis & {
  __agentosKept?: { tickets: Map<string, Ticket>; going: number };
};
const state = () => (shared.__agentosKept ??= { tickets: new Map(), going: 0 });
const imaging = globalThis as { __agentosKeptImages?: number };

export const KEPT_WORDS = {
  noRun: "No such run",
  noFile: "No such file",
  offline: (m: string) =>
    `${m} is offline. You can download it when it is back.`,
  offlineRemove: (m: string) => `${m} is offline. Try again when it is back.`,
  notReady: "This run's files aren't ready yet.",
  removed: "These files were removed.",
  expired: "These files were removed after 14 days.",
  older: (m: string) =>
    `${m} runs an older AgentOS that can't hand out kept files.`,
  busy: "Two downloads are going already. Try again when one ends.",
  noAnswer: (m: string) => `${m} didn't answer. Try again.`,
  changed: (m: string) => `That file changed on ${m} after it was kept.`,
  nothing: "Nothing was kept from this run.",
  ticket: "This download link has expired. Start it again from the run page.",
  notPicture: "That kept file isn't a picture.",
  pictures: "A few pictures are loading already. Try again in a moment.",
} as const;

/** A picture shown on the page: at most this big, and this many read at once */
export const IMAGE_MAX = KEPT_PICTURE_MAX;
const IMAGES_AT_ONCE = 4;

/**
 * A kept file shown as a picture (lib/commands/keep.ts isKeptPicture): a
 * screenshots step's PNG, or a kept file named as a picture
 */
export const isShotItem = (item: Pick<KeptFile, "kind" | "path" | "size">) =>
  isKeptPicture(item);

const online = (machineId: string) =>
  machineId === HERE ||
  (machinesOn() && linkHub().presence(machineId) === "online");

function record(id: string): KeptRecord | null {
  return parseKept(jobRow(id, "sent")?.kept);
}

/** The item n of a run's kept files, with its hash; or why it can't be had */
function keptItem(run: CommandRun, n: number, now = Date.now()): KeptFile {
  const rec = record(run.id);
  const view = run.kept;
  if (view.state === "unsupported")
    throw new CommandRefused(KEPT_WORDS.older(run.machineName), 409);
  if (view.state === "pending")
    throw new CommandRefused(KEPT_WORDS.notReady, 409);
  if (view.state === "removed")
    throw new CommandRefused(KEPT_WORDS.removed, 410);
  if (view.state === "expired" || (rec?.expiresAt && now >= rec.expiresAt))
    throw new CommandRefused(KEPT_WORDS.expired, 410);
  const item = rec?.items.find((i) => isKeptFile(i) && i.n === n) as
    | KeptFile
    | undefined;
  if (!item || view.state !== "done")
    throw new CommandRefused(KEPT_WORDS.noFile, 404);
  return item;
}

function runOf(id: string): CommandRun {
  const run = CMD_ID.test(id) ? commandView(id) : null;
  if (!run) throw new CommandRefused(KEPT_WORDS.noRun, 404);
  return run;
}

/** Reads one range of a kept file where it is: here, or on its machine */
async function readRange(
  run: CommandRun,
  n: number,
  from: number,
  max: number
): Promise<{ status: number; body: Buffer; error?: string }> {
  if (run.machineId === HERE) {
    const r = await readKeptRange(run.id, n, from, max);
    return r.ok
      ? { status: 200, body: r.bytes }
      : { status: r.status, body: Buffer.alloc(0) };
  }
  const answer = await caller(run.machineId).raw(
    "GET",
    `/${run.id}/kept/${n}?from=${from}&max=${max}`,
    undefined,
    undefined,
    max + 1024
  );
  let error: string | undefined;
  if (answer.status !== 200) {
    try {
      error = JSON.parse(answer.body.toString("utf8"))?.error;
    } catch {
      error = undefined;
    }
  }
  return { status: answer.status, body: answer.body, error };
}

/** A machine's refusal, in the user's words */
function refusal(
  run: CommandRun,
  answer: { status: number; error?: string }
): CommandRefused {
  const m = run.machineName;
  if (answer.status === 404 && answer.error === undefined)
    // Not a route there: a machine on an older build
    return new CommandRefused(KEPT_WORDS.older(m), 409);
  if (answer.status === 404) return new CommandRefused(KEPT_WORDS.noFile, 404);
  if (answer.status === 410) return new CommandRefused(KEPT_WORDS.expired, 410);
  if (answer.status === 409)
    return new CommandRefused(KEPT_WORDS.changed(m), 409);
  return new CommandRefused(KEPT_WORDS.noAnswer(m), 502);
}

/**
 * A ticket for one download, after checking it can work now (its machine
 * is there and answers), so a refusal is said on the page, not as a
 * broken download
 */
export async function keptTicket(
  id: string,
  nText: string,
  now = Date.now()
): Promise<{ url: string; name: string; size: number }> {
  if (!CMD_ID.test(id) || !KEPT_N.test(nText))
    throw new CommandRefused("Not that", 400);
  const n = Number(nText);
  const run = runOf(id);
  const item = keptItem(run, n, now);
  if (!online(run.machineId))
    throw new CommandRefused(KEPT_WORDS.offline(run.machineName), 409);
  if (state().going >= DOWNLOADS_MAX)
    throw new CommandRefused(KEPT_WORDS.busy, 429);
  let probe: { status: number; body: Buffer; error?: string };
  try {
    probe = await readRange(run, n, 0, 1);
  } catch {
    throw new CommandRefused(KEPT_WORDS.noAnswer(run.machineName), 502);
  }
  if (probe.status !== 200) throw refusal(run, probe);
  const s = state();
  for (const [key, t] of s.tickets) if (t.exp <= now) s.tickets.delete(key);
  while (s.tickets.size >= TICKETS_MAX) {
    const oldest = s.tickets.keys().next().value;
    if (oldest === undefined) break;
    s.tickets.delete(oldest);
  }
  const ticket = randomBytes(32).toString("base64url");
  s.tickets.set(ticket, { id, n, exp: now + TICKET_MS });
  return {
    url: `/api/commands/${id}/kept/${n}?t=${ticket}&machine=hub`,
    name: keptName(item.path, item.kind === "folder", n),
    size: item.size,
  };
}

/** Takes a ticket: once, for that run's file n, within its minute */
export function takeTicket(
  ticket: string,
  id: string,
  n: number,
  now = Date.now()
): boolean {
  if (!TICKET.test(ticket)) return false;
  const s = state();
  const t = s.tickets.get(ticket);
  if (!t) return false;
  s.tickets.delete(ticket);
  return t.id === id && t.n === n && t.exp > now;
}

/**
 * The download itself: the bytes, range by range, as the browser takes
 * them. The last range is held back until the whole file's hash is the one
 * its machine reported; a short, long or wrong file ends in an error, which
 * the browser shows as a failed download
 */
export function keptStream(
  id: string,
  n: number
): { body: ReadableStream<Uint8Array>; name: string; size: number } {
  const run = runOf(id);
  const item = keptItem(run, n);
  if (!online(run.machineId))
    throw new CommandRefused(KEPT_WORDS.offline(run.machineName), 409);
  const s = state();
  if (s.going >= DOWNLOADS_MAX) throw new CommandRefused(KEPT_WORDS.busy, 429);
  s.going++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    s.going = Math.max(0, s.going - 1);
  };
  const hash = createHash("sha256");
  let at = 0;
  let stopped = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (stopped) return;
      try {
        if (at >= item.size) {
          release();
          controller.close();
          return;
        }
        const want = Math.min(KEEP_CHUNK, item.size - at);
        const answer = await readRange(run, n, at, want);
        if (stopped) return;
        if (
          answer.status !== 200 ||
          answer.body.length === 0 ||
          answer.body.length > want
        ) {
          throw new Error(`range ${at}: ${answer.status}`);
        }
        hash.update(answer.body);
        at += answer.body.length;
        if (at === item.size) {
          if (hash.digest("hex") !== item.sha256) {
            throw new Error("its hash isn't the one its machine reported");
          }
          controller.enqueue(new Uint8Array(answer.body));
          release();
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(answer.body));
      } catch (error) {
        console.error("[kept] download", id, n, error);
        stopped = true;
        release();
        controller.error(error);
      }
    },
    cancel() {
      stopped = true;
      release();
    },
  });
  return {
    body,
    name: keptName(item.path, item.kind === "folder", n),
    size: item.size,
  };
}

/**
 * One kept picture, whole, for the user's page to show: read from its
 * machine range by range, checked against the size and hash its machine
 * reported, and a PNG, JPEG, GIF or WebP by its own first bytes. Only a
 * kept file named as a picture (a screenshots step's PNGs among them)
 */
export async function keptImage(
  id: string,
  nText: string
): Promise<{ bytes: Buffer; type: ImageType }> {
  if (!CMD_ID.test(id) || !KEPT_N.test(nText))
    throw new CommandRefused("Not that", 400);
  const n = Number(nText);
  const run = runOf(id);
  const item = keptItem(run, n);
  if (!isShotItem(item)) throw new CommandRefused(KEPT_WORDS.notPicture, 409);
  if (!online(run.machineId))
    throw new CommandRefused(KEPT_WORDS.offline(run.machineName), 409);
  const now = imaging.__agentosKeptImages ?? 0;
  if (now >= IMAGES_AT_ONCE) throw new CommandRefused(KEPT_WORDS.pictures, 429);
  imaging.__agentosKeptImages = now + 1;
  try {
    const parts: Buffer[] = [];
    const hash = createHash("sha256");
    let at = 0;
    while (at < item.size) {
      const want = Math.min(KEEP_CHUNK, item.size - at);
      const answer = await readRange(run, n, at, want);
      if (answer.status !== 200) throw refusal(run, answer);
      if (answer.body.length === 0 || answer.body.length > want)
        throw new CommandRefused(KEPT_WORDS.noAnswer(run.machineName), 502);
      hash.update(answer.body);
      parts.push(answer.body);
      at += answer.body.length;
    }
    const bytes = Buffer.concat(parts);
    if (hash.digest("hex") !== item.sha256)
      throw new CommandRefused(KEPT_WORDS.changed(run.machineName), 409);
    // Served by what its bytes are, never by its name
    const type = sniffImage(bytes);
    if (!type) throw new CommandRefused(KEPT_WORDS.notPicture, 409);
    return { bytes, type };
  } finally {
    imaging.__agentosKeptImages = Math.max(
      0,
      (imaging.__agentosKeptImages ?? 1) - 1
    );
  }
}

/** Removes a run's kept files now, where they are */
export async function removeRunKept(id: string): Promise<KeptView> {
  const run = runOf(id);
  const rec = record(id);
  if (!run.keep.length || !rec || !rec.items.some(isKeptFile)) {
    throw new CommandRefused(KEPT_WORDS.nothing, 409);
  }
  if (run.machineId === HERE) {
    await removeKept(id);
  } else {
    if (!online(run.machineId))
      throw new CommandRefused(KEPT_WORDS.offlineRemove(run.machineName), 409);
    const answer = await caller(run.machineId)
      .raw("DELETE", `/${id}/kept`)
      .catch(() => null);
    if (!answer || (answer.status !== 200 && answer.status !== 404)) {
      throw new CommandRefused(KEPT_WORDS.noAnswer(run.machineName), 502);
    }
  }
  const removed: KeptRecord = {
    state: "removed",
    items: rec.items,
    expiresAt: rec.expiresAt,
  };
  updateJob(id, "sent", { kept: JSON.stringify(removed) });
  return keptView(
    parseKeep(jobRow(id, "sent")?.keep),
    removed,
    run.machineName,
    Date.now()
  );
}

/** For tests: forget tickets and downloads */
export function resetKept(): void {
  shared.__agentosKept = { tickets: new Map(), going: 0 };
}
