/**
 * Kept files on the machine that ran the command (lib/commands/kept-store.ts)
 * against a real folder: what is kept and what isn't (links, hard links,
 * too big, too many, the per-run and per-machine caps), a folder packed by
 * the system tar with odd names, a run that never ran, reading a range only
 * from inside the kept folder, the sweep and removal.
 */

import test, { before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-kept-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

let store: typeof import("../../lib/commands/kept-store");
let jobs: typeof import("../../lib/jobs/store");
let exec: typeof import("../../lib/commands/exec");
let workDir: string;
let n = 0;

before(async () => {
  store = await import("../../lib/commands/kept-store");
  jobs = await import("../../lib/jobs/store");
  exec = await import("../../lib/commands/exec");
  workDir = (await import("../../lib/jobs/runner")).workDir();
  fs.mkdirSync(workDir, { recursive: true });
});

/** A run that ended, with its folder made by `make` */
function run(
  keep: string[],
  make: (cwd: string) => void,
  over: Record<string, unknown> = {}
) {
  const id = `cmd_${String(++n).padStart(12, "0")}`;
  const cwd = path.join(workDir, `proj-${id}`);
  fs.mkdirSync(cwd, { recursive: true });
  make(cwd);
  const paths = exec.runPaths(id);
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.writeFileSync(paths.spec, JSON.stringify({ cwd }));
  jobs.insertJob({
    id,
    role: "run",
    kind: "command",
    machine_id: "hub",
    title: "t",
    task: "",
    command: "true",
    state: "done",
    keep: JSON.stringify(keep),
  });
  jobs.updateJob(id, "run", {
    started_at: 1_000,
    ended_at: 2_000,
    ...over,
  });
  return { id, cwd, row: () => jobs.jobRow(id, "run")! };
}

const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

const why = (r: Awaited<ReturnType<typeof store.keepAfterEnd>>, p: string) =>
  (r.items.find((i) => i.path === p) as { why?: string } | undefined)?.why;

test("a file is copied, a missing one and links are not", async () => {
  const outside = path.join(tmp, "secret.txt");
  fs.writeFileSync(outside, "keys");
  const { id, row } = run(
    ["out/app.bin", "nothere.txt", "link.txt", "via/secret.txt", "hard.txt"],
    (cwd) => {
      fs.mkdirSync(path.join(cwd, "out"));
      fs.writeFileSync(path.join(cwd, "out", "app.bin"), "binary!");
      fs.symlinkSync(outside, path.join(cwd, "link.txt"));
      fs.symlinkSync(tmp, path.join(cwd, "via"));
      fs.writeFileSync(path.join(tmp, `hard-src-${n}`), "x");
      fs.linkSync(path.join(tmp, `hard-src-${n}`), path.join(cwd, "hard.txt"));
    }
  );
  const r = await store.keepAfterEnd(row(), 2_000);
  assert.equal(r.state, "done");
  const file = r.items.find((i) => i.path === "out/app.bin") as {
    n: number;
    size: number;
    sha256: string;
  };
  assert.equal(file.size, 7);
  assert.equal(file.sha256, sha(Buffer.from("binary!")));
  assert.equal(why(r, "nothere.txt"), "missing");
  assert.equal(why(r, "link.txt"), "link");
  assert.equal(why(r, "via/secret.txt"), "link");
  assert.equal(why(r, "hard.txt"), "hardlink");
  const fifo = await store.keepAfterEnd(
    run(["fifo"], (cwd) =>
      execFileSync("mkfifo", [path.join(cwd, "fifo")])
    ).row(),
    2_000
  );
  assert.equal(why(fifo, "fifo"), "not_file");
  // Recorded on its row, and the manifest is the truth
  assert.equal(JSON.parse(row().kept!).state, "done");
  const m = (await store.readManifest(id))!;
  assert.equal(m.total, 7);
  assert.equal(m.expiresAt, 2_000 + 14 * 86_400_000);
  const dir = store.keptDir(id);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(
    fs.statSync(path.join(dir, `${file.n}.bin`)).mode & 0o777,
    0o600
  );
  const range = await store.readKeptRange(id, file.n, 2, 3, 3_000);
  assert.ok(range.ok);
  if (range.ok) assert.equal(range.bytes.toString(), "nar");
});

test("a folder is packed by tar, with odd names, links as links", async () => {
  const { id, row } = run(["build/Feather.app"], (cwd) => {
    const app = path.join(cwd, "build", "Feather.app");
    fs.mkdirSync(path.join(app, "Contents", "-rf"), { recursive: true });
    fs.writeFileSync(path.join(app, "Contents", "Info.plist"), "<plist/>");
    fs.writeFileSync(path.join(app, "Contents", 'we"ird\nname .txt'), "odd");
    fs.writeFileSync(path.join(app, "Contents", "-rf", "x"), "dash");
    fs.symlinkSync("/etc/passwd", path.join(app, "Contents", "passwd"));
    fs.writeFileSync(path.join(cwd, "hard-src"), "h");
    fs.linkSync(path.join(cwd, "hard-src"), path.join(app, "hard"));
  });
  const r = await store.keepAfterEnd(row(), 2_000);
  const item = r.items[0] as { n: number; kind: string; leftOut?: number };
  assert.equal(item.kind, "folder");
  assert.equal(item.leftOut, 1);
  const out = path.join(tmp, `x-${id}`);
  fs.mkdirSync(out);
  execFileSync("tar", [
    "-xzf",
    path.join(store.keptDir(id), `${item.n}.bin`),
    "-C",
    out,
  ]);
  const app = path.join(out, "build", "Feather.app", "Contents");
  assert.equal(
    fs.readFileSync(path.join(app, "Info.plist"), "utf8"),
    "<plist/>"
  );
  assert.equal(
    fs.readFileSync(path.join(app, 'we"ird\nname .txt'), "utf8"),
    "odd"
  );
  assert.equal(fs.readFileSync(path.join(app, "-rf", "x"), "utf8"), "dash");
  // The link is a link, its target never read
  assert.ok(fs.lstatSync(path.join(app, "passwd")).isSymbolicLink());
  assert.ok(!fs.existsSync(path.join(out, "build", "Feather.app", "hard")));
  // No list file left behind
  assert.deepEqual(fs.readdirSync(store.keptDir(id)).sort(), [
    "0.bin",
    "manifest.json",
  ]);
});

test("too big, too many, too deep, and the per-run and per-machine caps", async () => {
  const saved = { ...store.keepLimits };
  try {
    store.keepLimits.item = 100;
    store.keepLimits.files = 20;
    store.keepLimits.depth = 3;
    store.keepLimits.run = 150;
    const r = await store.keepAfterEnd(
      run(["big.bin", "many", "deep", "a.bin", "b.bin"], (cwd) => {
        fs.writeFileSync(path.join(cwd, "big.bin"), Buffer.alloc(101));
        fs.mkdirSync(path.join(cwd, "many"));
        for (let i = 0; i < 21; i++)
          fs.writeFileSync(path.join(cwd, "many", `f${i}`), "x");
        fs.mkdirSync(path.join(cwd, "deep", "1", "2", "3", "4"), {
          recursive: true,
        });
        fs.writeFileSync(path.join(cwd, "a.bin"), Buffer.alloc(90));
        fs.writeFileSync(path.join(cwd, "b.bin"), Buffer.alloc(90));
      }).row(),
      2_000
    );
    assert.equal(why(r, "big.bin"), "too_big");
    assert.equal(why(r, "many"), "too_many");
    assert.equal(why(r, "deep"), "too_deep");
    assert.equal(why(r, "a.bin"), undefined);
    assert.equal(why(r, "b.bin"), "run_full");

    // The machine already keeps near its cap: nothing more
    store.keepLimits.run = 10_000;
    store.keepLimits.machine = 120;
    const full = await store.keepAfterEnd(
      run(["c.bin"], (cwd) =>
        fs.writeFileSync(path.join(cwd, "c.bin"), Buffer.alloc(90))
      ).row(),
      2_000
    );
    assert.equal(why(full, "c.bin"), "machine_full");
  } finally {
    Object.assign(store.keepLimits, saved);
  }
});

test("a sparse file past 2 GB is refused without reading it", async () => {
  const r = await store.keepAfterEnd(
    run(["huge.bin"], (cwd) => {
      const fd = fs.openSync(path.join(cwd, "huge.bin"), "w");
      fs.ftruncateSync(fd, 2 * 1024 ** 3 + 1);
      fs.closeSync(fd);
    }).row(),
    2_000
  );
  assert.equal(why(r, "huge.bin"), "too_big");
});

test("a run that never ran keeps nothing; a climbing list keeps nothing", async () => {
  const never = run(
    ["a.txt"],
    (cwd) => fs.writeFileSync(path.join(cwd, "a.txt"), "a"),
    {
      started_at: null,
    }
  );
  const r = await store.keepAfterEnd(never.row(), 2_000);
  assert.equal(why(r, "a.txt"), "never_ran");
  assert.ok(!fs.existsSync(store.keptDir(never.id)));
  const climb = run(["../x"], () => {});
  const c = await store.keepAfterEnd(climb.row(), 2_000);
  assert.equal(c.state, "none");
});

test("a run folder outside the work folders keeps nothing", async () => {
  const r = run(["a.txt"], (cwd) =>
    fs.writeFileSync(path.join(cwd, "a.txt"), "a")
  );
  fs.writeFileSync(exec.runPaths(r.id).spec, JSON.stringify({ cwd: tmp }));
  const out = await store.keepAfterEnd(r.row(), 2_000);
  assert.equal(why(out, "a.txt"), "missing");
});

test("ranges are read only from a real kept folder and an unchanged file", async () => {
  const r = run(["a.txt"], (cwd) =>
    fs.writeFileSync(path.join(cwd, "a.txt"), "hello world")
  );
  await store.keepAfterEnd(r.row(), 2_000);
  const dir = store.keptDir(r.id);
  assert.deepEqual(await store.readKeptRange(r.id, 0, 99, 1, 3_000), {
    ok: false,
    status: 416,
  });
  assert.deepEqual(await store.readKeptRange(r.id, 4, 0, 1, 3_000), {
    ok: false,
    status: 404,
  });
  assert.deepEqual(
    await store.readKeptRange(r.id, 0, 0, 1, 2_000 + 15 * 86_400_000),
    { ok: false, status: 410 }
  );
  // The file changed size: refused
  fs.appendFileSync(path.join(dir, "0.bin"), "!");
  assert.deepEqual(await store.readKeptRange(r.id, 0, 0, 1, 3_000), {
    ok: false,
    status: 409,
  });
  // Swapped for a link: never followed
  fs.rmSync(path.join(dir, "0.bin"));
  const secret = path.join(tmp, "s.txt");
  fs.writeFileSync(secret, "hello world");
  fs.symlinkSync(secret, path.join(dir, "0.bin"));
  assert.deepEqual(await store.readKeptRange(r.id, 0, 0, 5, 3_000), {
    ok: false,
    status: 404,
  });
  // The whole kept folder a link to elsewhere: not read
  const other = run(["a.txt"], (cwd) =>
    fs.writeFileSync(path.join(cwd, "a.txt"), "hello world")
  );
  await store.keepAfterEnd(other.row(), 2_000);
  const real = path.join(tmp, `moved-${other.id}`);
  fs.renameSync(store.keptDir(other.id), real);
  fs.symlinkSync(real, store.keptDir(other.id));
  assert.equal(await store.readManifest(other.id), null);
  assert.deepEqual(await store.readKeptRange(other.id, 0, 0, 5, 3_000), {
    ok: false,
    status: 404,
  });
  // Removing it only unlinks the link: what it pointed at stays
  assert.equal(await store.removeKept(other.id), true);
  assert.ok(fs.existsSync(path.join(real, "0.bin")));
  assert.ok(!fs.existsSync(store.keptDir(other.id)));
  // Bad ids are nothing
  assert.deepEqual(await store.readKeptRange("../x", 0, 0, 1), {
    ok: false,
    status: 404,
  });
  assert.equal(await store.removeKept("cmd_../../x"), false);
});

test("the sweep removes kept files past their time, and removal is at once", async () => {
  const a = run(["a.txt"], (cwd) =>
    fs.writeFileSync(path.join(cwd, "a.txt"), "a")
  );
  const b = run(["b.txt"], (cwd) =>
    fs.writeFileSync(path.join(cwd, "b.txt"), "b")
  );
  await store.keepAfterEnd(a.row(), 2_000);
  await store.keepAfterEnd(b.row(), Date.now());
  jobs.updateJob(b.id, "run", { ended_at: Date.now() });
  await store.keepAfterEnd(jobs.jobRow(b.id, "run")!, Date.now());
  const removed = await store.sweepKept(2_000 + 14 * 86_400_000 + 1);
  assert.ok(removed >= 1);
  assert.ok(!fs.existsSync(store.keptDir(a.id)));
  // A folder with no manifest goes only after a day
  const stray = store.keptDir("cmd_ffffffffffff");
  fs.mkdirSync(stray, { recursive: true });
  await store.sweepKept(Date.now());
  assert.ok(fs.existsSync(stray));
  await store.sweepKept(Date.now() + 2 * 86_400_000);
  assert.ok(!fs.existsSync(stray));
  assert.equal(await store.removeKept(b.id), true);
  assert.ok(!fs.existsSync(store.keptDir(b.id)));
  // Already gone: still fine
  assert.equal(await store.removeKept(b.id), true);
});

test("two runs ending together never pass the machine's cap between them", async () => {
  const saved = { ...store.keepLimits };
  try {
    store.keepLimits.machine = (await store.keptTotal()) + 150;
    const a = run(["a.bin"], (cwd) =>
      fs.writeFileSync(path.join(cwd, "a.bin"), Buffer.alloc(100))
    );
    const b = run(["b.bin"], (cwd) =>
      fs.writeFileSync(path.join(cwd, "b.bin"), Buffer.alloc(100))
    );
    const [ra, rb] = await Promise.all([
      store.keepAfterEnd(a.row(), 2_000),
      store.keepAfterEnd(b.row(), 2_000),
    ]);
    // The first keeps its file; the second sees it and is refused in words
    assert.equal(why(ra, "a.bin"), undefined);
    assert.equal(why(rb, "b.bin"), "machine_full");
    assert.ok((await store.keptTotal()) <= store.keepLimits.machine);
  } finally {
    Object.assign(store.keepLimits, saved);
  }
});

test("a FIFO is never waited on: named directly, or swapped in after the look", async () => {
  const r = run(["pipe"], (cwd) =>
    execFileSync("mkfifo", [path.join(cwd, "pipe")])
  );
  const out = await store.keepAfterEnd(r.row(), 2_000);
  assert.equal(why(out, "pipe"), "not_file");

  // Looked at as a regular file, then swapped for a FIFO before the open
  const dir = fs.mkdtempSync(path.join(tmp, "swap-"));
  const file = path.join(dir, "app.bin");
  fs.writeFileSync(file, "x");
  const stat = fs.lstatSync(file);
  fs.unlinkSync(file);
  execFileSync("mkfifo", [file]);
  const kept = await Promise.race([
    store.keepFile({ full: file, stat }, path.join(dir, "out.tmp"), 1e9),
    new Promise((_, no) => setTimeout(() => no(new Error("it waited")), 3000)),
  ]);
  assert.deepEqual(kept, { ok: false, why: "link" });
});
