/**
 * The only way the pull request reader talks to GitHub: the gh program
 * already signed in on this server, started with a fixed argument list and
 * no shell, a time limit and a cap on what it prints. runGh only reads:
 * every argument list is checked against the few read shapes below before
 * anything starts. runGhWrite, at the end, runs only the writes of
 * lib/pulls/gh-write.ts (approve, merge, and a review thread's reply,
 * resolve or reopen), checked by their own allowlist, and only
 * lib/pulls/write.ts calls it. Server only.
 *
 * One test seam: AGENTOS_FAKE_GH_DIR (set only by the test rig and the unit
 * tests, never by a request) points the reader at a folder of recorded
 * answers instead of starting gh; a write is recorded there and answered
 * from it, never sent.
 */

import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { memory } from "./cache";
import { assertWriteAllowed, classifyWrite } from "./gh-write";
import { isBranchName } from "./slug";
import {
  isRepoSlug,
  JOB_ID,
  PR_NUMBER_MAX,
  SHA,
  type GhProblem,
  type WriteProblem,
} from "./types";

export const LIST_FIELDS =
  "number,title,url,isDraft,author,headRefName,headRefOid,baseRefName,isCrossRepository,reviewDecision,reviewRequests,statusCheckRollup,createdAt,updatedAt";

export const VIEW_FIELDS = `${LIST_FIELDS},state,body,mergeable,mergeStateStatus,files,commits,additions,deletions,changedFiles`;

/** The one GraphQL call: a read query for review threads that changes nothing */
export const THREADS_QUERY =
  "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){totalCount nodes{id isResolved isOutdated path line startLine originalLine diffSide comments(first:20){totalCount nodes{author{login} body createdAt diffHunk}}}}}}}";

/**
 * The one more read before a merge: what the signed-in user may do, the
 * merge methods the repository allows, whether it deletes branches itself
 * and whether the base has a merge queue. Changes nothing.
 */
export const REPO_QUERY =
  "query($owner:String!,$name:String!,$base:String!){repository(owner:$owner,name:$name){viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed deleteBranchOnMerge mergeQueue(branch:$base){id}}}";

const validNumber = (n: number) =>
  Number.isInteger(n) && n >= 1 && n <= PR_NUMBER_MAX;

function checkSlug(slug: string): string {
  if (!isRepoSlug(slug)) throw new Error("pulls: not a repository");
  return slug;
}

function checkNumber(n: number): string {
  if (!validNumber(n)) throw new Error("pulls: not a pull request number");
  return String(n);
}

/** Every gh argument list the reader uses; nothing else builds one */
export const buildArgs = {
  viewer: (): string[] => ["api", "user"],
  list: (slug: string): string[] => [
    "pr",
    "list",
    "-R",
    checkSlug(slug),
    "--state",
    "open",
    "--limit",
    "50",
    "--json",
    LIST_FIELDS,
  ],
  view: (slug: string, n: number): string[] => [
    "pr",
    "view",
    checkNumber(n),
    "-R",
    checkSlug(slug),
    "--json",
    VIEW_FIELDS,
  ],
  threads: (slug: string, n: number): string[] => {
    const [owner, name] = checkSlug(slug).split("/");
    // -f keeps owner and name as plain strings (-F would read "@file" and
    // turn digits into numbers); -F makes the number an Int
    return [
      "api",
      "graphql",
      "-f",
      `query=${THREADS_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${checkNumber(n)}`,
    ];
  },
  diff: (slug: string, n: number): string[] => [
    "pr",
    "diff",
    checkNumber(n),
    "-R",
    checkSlug(slug),
    "--color",
    "never",
  ],
  checkRuns: (slug: string, sha: string): string[] => {
    if (!SHA.test(sha)) throw new Error("pulls: not a commit");
    return [
      "api",
      `repos/${checkSlug(slug)}/commits/${sha}/check-runs?per_page=100&filter=latest`,
    ];
  },
  log: (slug: string, jobId: string): string[] => {
    if (!JOB_ID.test(jobId)) throw new Error("pulls: not a job");
    return ["api", `repos/${checkSlug(slug)}/actions/jobs/${jobId}/logs`];
  },
  job: (slug: string, jobId: string): string[] => {
    if (!JOB_ID.test(jobId)) throw new Error("pulls: not a job");
    return ["api", `repos/${checkSlug(slug)}/actions/jobs/${jobId}`];
  },
  repo: (slug: string, base: string): string[] => {
    const [owner, name] = checkSlug(slug).split("/");
    if (!isBranchName(base)) throw new Error("pulls: not a branch");
    return [
      "api",
      "graphql",
      "-f",
      `query=${REPO_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-f",
      `base=${base}`,
    ];
  },
};

// Refused wherever they appear (belt and braces: the shapes below already
// leave no room for them)
const REFUSED = new Set([
  "-X",
  "--method",
  "--input",
  "-H",
  "--header",
  "--hostname",
  "--paginate",
  "--web",
  "-w",
]);

const NUMBER_ARG = /^[1-9][0-9]{0,8}$/;

function apiPathAllowed(p: string): boolean {
  const m =
    /^repos\/([^/]+\/[^/]+)\/(?:commits\/[0-9a-f]{40}\/check-runs\?per_page=100&filter=latest|actions\/jobs\/[0-9]{1,20}(?:\/logs)?)$/.exec(
      p
    );
  return !!m && isRepoSlug(m[1]);
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Throws unless `args` is exactly one of the read shapes buildArgs makes.
 * Runs inside runGh before anything starts, real or recorded.
 */
export function assertAllowed(args: readonly unknown[]): void {
  const refuse = (why: string): never => {
    throw new Error(`pulls: gh call refused (${why})`);
  };
  if (!Array.isArray(args) || args.length < 2 || args.length > 12)
    refuse("shape");
  for (const a of args) {
    if (typeof a !== "string") refuse("type");
    const s = a as string;
    if (s.includes("\0") || /[\r\n]/.test(s)) refuse("control");
    if (
      REFUSED.has(s) ||
      s.startsWith("-X") ||
      s.startsWith("--method") ||
      s.startsWith("--jq") ||
      s.startsWith("--template") ||
      s.startsWith("--input") ||
      s.startsWith("--header") ||
      s.startsWith("--hostname") ||
      s === "-q" ||
      s === "-t"
    )
      refuse("flag");
  }
  const a = args as string[];
  // gh api sends POST by itself once any field is added. Only the two
  // GraphQL reads carry fields; every other api call is its path alone
  if (a[0] === "api" && a[1] !== "graphql") {
    if (a.length !== 2) refuse("api fields");
  }
  if (!(a[0] === "api" && a[1] === "graphql")) {
    for (const s of a)
      if (/^(?:-f|-F|--field|--raw-field)(?:$|=)/.test(s) || /^-[fF]./.test(s))
        refuse("field");
  }
  const n = NUMBER_ARG.test(a[2] ?? "") ? Number(a[2]) : NaN;
  const shapeOk = (() => {
    if (a[0] === "api" && a[1] === "user") return a.length === 2;
    if (a[0] === "pr" && a[1] === "list")
      return isRepoSlug(a[3]) && same(a, buildArgs.list(a[3]));
    if (a[0] === "pr" && a[1] === "view")
      return (
        validNumber(n) && isRepoSlug(a[4]) && same(a, buildArgs.view(a[4], n))
      );
    if (a[0] === "pr" && a[1] === "diff")
      return (
        validNumber(n) && isRepoSlug(a[4]) && same(a, buildArgs.diff(a[4], n))
      );
    if (a[0] === "api" && a[1] === "graphql") {
      if (a.length !== 10) return false;
      const owner = a[5]?.startsWith("owner=") ? a[5].slice(6) : "";
      const name = a[7]?.startsWith("name=") ? a[7].slice(5) : "";
      const slug = `${owner}/${name}`;
      if (!isRepoSlug(slug)) return false;
      if (a[3] === `query=${THREADS_QUERY}`) {
        const num = a[9]?.startsWith("number=") ? a[9].slice(7) : "";
        return (
          NUMBER_ARG.test(num) && same(a, buildArgs.threads(slug, Number(num)))
        );
      }
      if (a[3] === `query=${REPO_QUERY}`) {
        const base = a[9]?.startsWith("base=") ? a[9].slice(5) : "";
        return isBranchName(base) && same(a, buildArgs.repo(slug, base));
      }
      return false;
    }
    if (a[0] === "api") return a.length === 2 && apiPathAllowed(a[1]);
    return false;
  })();
  if (!shapeOk) refuse("not a read shape");
}

export type GhResult =
  | { ok: true; out: string; cut: boolean }
  /** http: the status gh reported ("HTTP 404"), when it said one */
  | { ok: false; problem: GhProblem; http?: number };

/** The HTTP status in gh's error text, if any */
export function httpStatus(stderr: string): { http?: number } {
  const m = /\bHTTP (\d{3})\b/.exec(stderr);
  return m ? { http: Number(m[1]) } : {};
}

export interface GhOptions {
  timeoutMs: number;
  capBytes: number;
  /** "head" keeps the first capBytes, "tail" the last */
  keep: "head" | "tail";
  /** Over the cap in head mode: too_large instead of the cut text */
  failOnOverflow: boolean;
}

export interface GhFailure {
  spawnError?: { code?: string } | null;
  code?: number | null;
  stderr?: string;
  timedOut?: boolean;
  overflow?: boolean;
}

/** Why a gh call gave nothing, from how it ended. Pure */
export function classify(f: GhFailure): GhProblem {
  if (f.spawnError?.code === "ENOENT") return "gh_missing";
  if (f.timedOut) return "timeout";
  if (f.overflow) return "too_large";
  const err = f.stderr ?? "";
  if (
    f.code === 4 ||
    /gh auth login|not logged in|authentication required|HTTP 401|bad credentials/i.test(
      err
    )
  )
    return "signed_out";
  if (/rate limit/i.test(err)) return "rate_limited";
  if (
    /Could not resolve to a Repository|HTTP 404|Not Found|HTTP 403|Resource not accessible|SAML/i.test(
      err
    )
  )
    return "no_access";
  return "failed";
}

/**
 * Which of the reader's calls an argument list is, by name only: a log line
 * never carries a repository, a commit or gh's own words (they can name a
 * private repository)
 */
export function callKind(args: string[]): string {
  if (args[0] === "pr") return args[1] === "list" ? "list" : (args[1] ?? "pr");
  if (args[1] === "user") return "viewer";
  if (args[1] === "graphql")
    return args[3] === `query=${REPO_QUERY}` ? "repo" : "threads";
  if (args[1] === "--method" && /\/reviews$/.test(args[3] ?? ""))
    return "approve";
  if (/\/check-runs\?/.test(args[1] ?? "")) return "checkRuns";
  if (/\/logs$/.test(args[1] ?? "")) return "log";
  if (/\/actions\/jobs\/\d+$/.test(args[1] ?? "")) return "job";
  return "api";
}

/** The one line a failed call logs: its kind, the problem and the HTTP status */
export function failureLog(
  args: string[],
  problem: GhProblem,
  http?: number
): string {
  return `[pulls] gh ${callKind(args)}: ${problem}${http ? ` (HTTP ${http})` : ""}`;
}

/** The cap applied to a whole answer (the recorded ones, and tests) */
export function capOutput(buf: Buffer, opts: GhOptions): GhResult {
  if (buf.length <= opts.capBytes)
    return { ok: true, out: buf.toString("utf8"), cut: false };
  if (opts.keep === "tail")
    return {
      ok: true,
      out: buf.subarray(buf.length - opts.capBytes).toString("utf8"),
      cut: true,
    };
  if (opts.failOnOverflow) return { ok: false, problem: "too_large" };
  return {
    ok: true,
    out: buf.subarray(0, opts.capBytes).toString("utf8"),
    cut: true,
  };
}

const STDERR_KEEP = 4096;

function ghEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_PAGER: "",
    PAGER: "cat",
    NO_COLOR: "1",
    CLICOLOR: "0",
    GH_HOST: "github.com",
  };
  delete env.GH_FORCE_TTY;
  delete env.GH_REPO;
  delete env.GH_DEBUG;
  delete env.DEBUG;
  return env;
}

function spawnGh(args: string[], opts: GhOptions): Promise<GhResult> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("gh", args, {
        shell: false,
        cwd: os.homedir(),
        stdio: ["ignore", "pipe", "pipe"],
        env: ghEnv(),
      });
    } catch (e) {
      resolve({
        ok: false,
        problem: classify({ spawnError: e as { code?: string } }),
      });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let overflow = false;
    let timedOut = false;
    let done = false;
    const finish = (r: GhResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
      // Something gh started may still hold its output open, and "close"
      // waits for that: let go of the pipes and end now, so the slot frees
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish({ ok: false, problem: "timeout" });
    }, opts.timeoutMs);

    child.stdout!.on("data", (chunk: Buffer) => {
      if (overflow && opts.keep === "head") return;
      chunks.push(chunk);
      size += chunk.length;
      if (opts.keep === "tail") {
        // Keep only what the last capBytes need
        while (chunks.length > 1 && size - chunks[0].length >= opts.capBytes) {
          size -= chunks.shift()!.length;
        }
        if (size > opts.capBytes) overflow = true;
      } else if (size > opts.capBytes) {
        overflow = true;
        child.kill("SIGKILL");
      }
    });
    child.stderr!.on("data", (chunk: Buffer) => {
      if (stderr.length < STDERR_KEEP)
        stderr += chunk.toString("utf8").slice(0, STDERR_KEEP - stderr.length);
    });
    child.on("error", (e) => {
      finish({
        ok: false,
        problem: classify({ spawnError: e as { code?: string } }),
      });
    });
    child.on("close", (code) => {
      if (timedOut) return finish({ ok: false, problem: "timeout" });
      const buf = Buffer.concat(chunks);
      if (overflow && opts.keep === "head") {
        // gh was stopped at the cap: its exit code says nothing
        return finish(capOutput(buf, opts));
      }
      if (code !== 0) {
        const problem = classify({ code, stderr });
        const http = httpStatus(stderr);
        console.error(failureLog(args, problem, http.http));
        return finish({ ok: false, problem, ...http });
      }
      finish(capOutput(buf, opts));
    });
  });
}

// The seam: recorded answers instead of gh

export interface FakeCall {
  args: string[];
  out?: string;
  code?: number;
  stderr?: string;
  /** A write's failure only: what gh printed (GitHub's REST error lands here) */
  stdout?: string;
  missing?: true;
  timeout?: true;
}

const OUT_NAME = /^[A-Za-z0-9._-]{1,100}$/;

const globalForSeam = globalThis as typeof globalThis & {
  __agentosPullsSeamLogged?: string;
  __agentosPullsGhCalls?: number;
};

/** How many gh calls (real or recorded) this process has made */
export function ghCallCount(): number {
  return globalForSeam.__agentosPullsGhCalls ?? 0;
}

function fakeGh(dir: string, args: string[], opts: GhOptions): GhResult {
  const fail: GhResult = { ok: false, problem: "failed" };
  if (!path.isAbsolute(dir)) return fail;
  let root: string;
  let calls: FakeCall[];
  try {
    root = fs.realpathSync(dir);
    if (!fs.statSync(root).isDirectory()) return fail;
    const index = JSON.parse(
      fs.readFileSync(path.join(root, "index.json"), "utf8")
    ) as { calls?: unknown };
    calls = Array.isArray(index.calls) ? (index.calls as FakeCall[]) : [];
  } catch {
    return fail;
  }
  if (globalForSeam.__agentosPullsSeamLogged !== root) {
    globalForSeam.__agentosPullsSeamLogged = root;
    console.log(`[pulls] reading recorded GitHub answers from ${root}`);
  }
  const entry = calls.find(
    (c) =>
      c &&
      Array.isArray(c.args) &&
      c.args.length === args.length &&
      c.args.every((v, i) => v === args[i])
  );
  if (!entry) return fail;
  if (entry.missing) return { ok: false, problem: "gh_missing" };
  if (entry.timeout) return { ok: false, problem: "timeout" };
  if (typeof entry.code === "number" && entry.code !== 0) {
    const stderr = String(entry.stderr ?? "").slice(0, STDERR_KEEP);
    return {
      ok: false,
      problem: classify({ code: entry.code, stderr }),
      ...httpStatus(stderr),
    };
  }
  if (entry.out === undefined) return { ok: true, out: "", cut: false };
  if (typeof entry.out !== "string" || !OUT_NAME.test(entry.out)) return fail;
  try {
    const file = fs.realpathSync(path.join(root, entry.out));
    if (path.dirname(file) !== root) return fail;
    return capOutput(fs.readFileSync(file), opts);
  } catch {
    return fail;
  }
}

/**
 * The PR poller's own `gh pr list` (lib/pr-poller.ts), answered from the
 * recorded answers while AGENTOS_FAKE_GH_DIR is set: a local test server
 * can run auto-fix's whole loop without GitHub. Null when it isn't set
 */
export function fakePollerList(args: string[]): GhResult | null {
  const fake = process.env.AGENTOS_FAKE_GH_DIR;
  if (!fake) return null;
  return fakeGh(fake, args, GH_LIMITS.list);
}

/** The recorded answers are in use: the poller doesn't ask gh if it is signed in */
export const fakeGhOn = (): boolean => !!process.env.AGENTOS_FAKE_GH_DIR;

/** Run one allowed gh call (or read its recorded answer), at most 3 at a time */
export async function runGh(
  args: string[],
  opts: GhOptions
): Promise<GhResult> {
  assertAllowed(args);
  globalForSeam.__agentosPullsGhCalls = ghCallCount() + 1;
  const fake = process.env.AGENTOS_FAKE_GH_DIR;
  if (fake) return fakeGh(fake, args, opts);
  return memory().gh.run(() => spawnGh(args, opts));
}

/** Each call's limits */
export const GH_LIMITS = {
  viewer: {
    timeoutMs: 10_000,
    capBytes: 64 * 1024,
    keep: "head",
    failOnOverflow: true,
  },
  list: {
    timeoutMs: 20_000,
    capBytes: 4 * 1024 * 1024,
    keep: "head",
    failOnOverflow: true,
  },
  view: {
    timeoutMs: 20_000,
    capBytes: 4 * 1024 * 1024,
    keep: "head",
    failOnOverflow: true,
  },
  threads: {
    timeoutMs: 20_000,
    capBytes: 2 * 1024 * 1024,
    keep: "head",
    failOnOverflow: true,
  },
  diff: {
    timeoutMs: 30_000,
    capBytes: 2 * 1024 * 1024,
    keep: "head",
    failOnOverflow: false,
  },
  checkRuns: {
    timeoutMs: 15_000,
    capBytes: 2 * 1024 * 1024,
    keep: "head",
    failOnOverflow: true,
  },
  log: {
    timeoutMs: 30_000,
    capBytes: 512 * 1024,
    keep: "tail",
    failOnOverflow: false,
  },
  job: {
    timeoutMs: 15_000,
    capBytes: 512 * 1024,
    keep: "head",
    failOnOverflow: true,
  },
  repo: {
    timeoutMs: 15_000,
    capBytes: 64 * 1024,
    keep: "head",
    failOnOverflow: true,
  },
} as const satisfies Record<string, GhOptions>;

// Writes: approve and merge (lib/pulls/gh-write.ts). Only lib/pulls/write.ts
// calls runGhWrite (tests/unit/pulls-safety.test.ts pins that)

export type GhWriteResult =
  | { ok: true; out: string }
  | { ok: false; problem: WriteProblem; http?: number };

const WRITE_KEEP = 4096;

/** One write at a time in this process, whatever the caller does */
const globalForWrite = globalThis as typeof globalThis & {
  __agentosPullsWriteRunning?: boolean;
};

/** Keeps a little of what gh said on failure, for classifyWrite only */
function spawnGhWrite(args: string[], opts: GhOptions): Promise<GhWriteResult> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("gh", args, {
        shell: false,
        cwd: os.homedir(),
        stdio: ["ignore", "pipe", "pipe"],
        env: ghEnv(),
      });
    } catch (e) {
      resolve({
        ok: false,
        problem: classifyWrite({ spawnError: e as { code?: string } }),
      });
      return;
    }
    let stdout = "";
    let size = 0;
    let stderr = "";
    let done = false;
    const finish = (r: GhWriteResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish({ ok: false, problem: "timeout" });
    }, opts.timeoutMs);
    child.stdout!.on("data", (chunk: Buffer) => {
      // Cut at the cap, never killed: the write may already be done
      if (size >= opts.capBytes) return;
      const piece = chunk.subarray(0, opts.capBytes - size);
      size += piece.length;
      stdout += piece.toString("utf8");
    });
    child.stderr!.on("data", (chunk: Buffer) => {
      if (stderr.length < WRITE_KEEP)
        stderr += chunk.toString("utf8").slice(0, WRITE_KEEP - stderr.length);
    });
    child.on("error", (e) => {
      finish({
        ok: false,
        problem: classifyWrite({ spawnError: e as { code?: string } }),
      });
    });
    child.on("close", (code) => {
      if (done) return;
      if (code !== 0) {
        const http = httpStatus(stderr);
        return finish({
          ok: false,
          problem: classifyWrite({ code, stderr, stdout }),
          ...http,
        });
      }
      finish({ ok: true, out: stdout });
    });
  });
}

/**
 * The seam for writes: what would have been sent is recorded, one JSON line
 * per call, in writes.jsonl beside the recorded answers, and the answer
 * comes from index.json. A real gh is never started.
 */
function fakeGhWrite(dir: string, args: string[]): GhWriteResult {
  const fail: GhWriteResult = { ok: false, problem: "failed" };
  if (!path.isAbsolute(dir)) return fail;
  let root: string;
  let calls: FakeCall[];
  try {
    root = fs.realpathSync(dir);
    if (!fs.statSync(root).isDirectory()) return fail;
    fs.appendFileSync(
      path.join(root, "writes.jsonl"),
      `${JSON.stringify({ at: new Date().toISOString(), args })}\n`,
      { flag: "a", mode: 0o600 }
    );
    const index = JSON.parse(
      fs.readFileSync(path.join(root, "index.json"), "utf8")
    ) as { calls?: unknown };
    calls = Array.isArray(index.calls) ? (index.calls as FakeCall[]) : [];
  } catch {
    return fail;
  }
  const entry = calls.find(
    (c) =>
      c &&
      Array.isArray(c.args) &&
      c.args.length === args.length &&
      c.args.every((v, i) => v === args[i])
  );
  if (!entry) return fail;
  if (entry.missing) return { ok: false, problem: "gh_missing" };
  if (entry.timeout) return { ok: false, problem: "timeout" };
  if (typeof entry.code === "number" && entry.code !== 0) {
    const stderr = String(entry.stderr ?? "").slice(0, WRITE_KEEP);
    const stdout = String(entry.stdout ?? "").slice(0, WRITE_KEEP);
    return {
      ok: false,
      problem: classifyWrite({ code: entry.code, stderr, stdout }),
      ...httpStatus(stderr),
    };
  }
  return { ok: true, out: "" };
}

/**
 * Run one allowed write (or record it and read its recorded answer). Checks
 * the write allowlist only; never the read one, and runGh never takes a
 * write. One at a time; the caller keeps its own lock too.
 */
export async function runGhWrite(
  args: string[],
  opts: GhOptions
): Promise<GhWriteResult> {
  assertWriteAllowed(args);
  if (globalForWrite.__agentosPullsWriteRunning)
    throw new Error("pulls: a write is already running");
  globalForWrite.__agentosPullsWriteRunning = true;
  globalForSeam.__agentosPullsGhCalls = ghCallCount() + 1;
  try {
    const fake = process.env.AGENTOS_FAKE_GH_DIR;
    if (fake) return fakeGhWrite(fake, args);
    return await spawnGhWrite(args, opts);
  } finally {
    globalForWrite.__agentosPullsWriteRunning = false;
  }
}
