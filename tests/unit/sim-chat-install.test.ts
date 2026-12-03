// A chat installs a kept app (lib/sim/chat-install.ts) with the real system
// tar: only its own run's kept .app, checked by hash, unpacked inside a
// fresh folder that is always removed.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installKept, type InstallDeps } from "../../lib/sim/chat-install";
import { fakeSimctl } from "../../lib/sim/simctl";
import type { UsageLine } from "../../lib/sim/usage";

const UDID = "A27E077A-EB5C-4588-99A7-0567DA63FCEB";
const RUN = "cmd_1a2b3c4d5e6f";
const CHAT = { session: "s_toolbar", title: "Toolbar fix", hub: "Unraid" };

function setup(
  o: {
    files?: (work: string) => void;
    keepPath?: string;
    extraTar?: string[];
    origin?: string | null;
    commands?: boolean;
    booted?: boolean;
    expiresAt?: number;
  } = {}
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sim-install-"));
  const work = path.join(root, "work");
  const kept = path.join(root, "kept");
  const sim = path.join(root, "sim");
  const runDir = path.join(kept, RUN);
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  const keepPath = o.keepPath ?? "build/Feather.app";
  if (o.files) o.files(work);
  else {
    fs.mkdirSync(path.join(work, keepPath), { recursive: true });
    fs.writeFileSync(
      path.join(work, keepPath, "Info.plist"),
      JSON.stringify({
        CFBundleIdentifier: "com.example.Feather",
        CFBundleName: "FeatherBuilder",
      })
    );
  }
  const bin = path.join(runDir, "0.bin");
  execFileSync("tar", [
    "-c",
    "-z",
    "-f",
    bin,
    "-C",
    work,
    ...(o.extraTar ?? [`./${keepPath}`]),
  ]);
  const sha = createHash("sha256").update(fs.readFileSync(bin)).digest("hex");
  const usage: UsageLine[] = [];
  const s = fakeSimctl(
    {
      name: "Mac Studio",
      devices: [
        {
          udid: UDID,
          name: "iPhone Air",
          runtime: "iOS 27.1",
          state: o.booted === false ? "Shutdown" : "Booted",
        },
      ],
      helper: ["/x"],
      still: "/x",
    },
    10
  );
  const deps: InstallDeps = {
    commandsAllowed: () => o.commands ?? true,
    runRow: (id) =>
      id === RUN
        ? {
            kind: "command",
            origin_session: o.origin === undefined ? CHAT.session : o.origin,
          }
        : null,
    manifest: async (id) =>
      id === RUN
        ? {
            expiresAt: o.expiresAt ?? Date.now() + 1e9,
            items: [
              {
                n: 0,
                path: keepPath,
                kind: "folder",
                size: fs.statSync(bin).size,
                sha256: sha,
              },
            ],
          }
        : null,
    keptDir: (id) => path.join(kept, id),
    keptRoot: () => kept,
    simctl: () => s,
    simHome: () => sim,
    freeBytes: async () => 100 * 1024 ** 3,
    minFree: 1024,
    macName: () => "Mac Studio",
    usage: (l) => usage.push(l),
    now: () => Date.now(),
  };
  const item = { run: RUN, n: 0, sha256: sha, path: keepPath };
  return { root, deps, item, usage, s, sim, bin, kept };
}

const device = { udid: UDID, name: "iPhone Air" };
const leftovers = (sim: string) =>
  fs.existsSync(path.join(sim, "tmp"))
    ? fs.readdirSync(path.join(sim, "tmp"))
    : [];

test("its own run's kept .app installs; the bundle id is read; the folder is removed; the run is logged", async () => {
  const t = setup();
  const r = await installKept(CHAT, t.item, device, t.deps);
  assert.deepEqual(r, {
    ok: true,
    app: { bundleId: "com.example.Feather", name: "FeatherBuilder" },
  });
  assert.equal(await t.s.appInstalled(UDID, "com.example.Feather"), true);
  assert.deepEqual(leftovers(t.sim), []);
  assert.equal(fs.statSync(path.join(t.sim, "tmp")).mode & 0o777, 0o700);
  assert.equal(t.usage.length, 1);
  assert.equal(t.usage[0].kind, "install");
  assert.equal(t.usage[0].run, RUN);
  assert.equal(t.usage[0].app, "FeatherBuilder");
  assert.equal(t.usage[0].bundle, "com.example.Feather");
  fs.rmSync(t.root, { recursive: true, force: true });
});

test("refused: commands off, another chat's run, an unknown run, a changed file, a gone manifest", async () => {
  let t = setup({ commands: false });
  assert.deepEqual(await installKept(CHAT, t.item, device, t.deps), {
    code: "commands_off",
  });
  t = setup({ origin: "s_other" });
  assert.deepEqual(await installKept(CHAT, t.item, device, t.deps), {
    code: "no_run",
  });
  t = setup({ origin: null });
  assert.deepEqual(await installKept(CHAT, t.item, device, t.deps), {
    code: "no_run",
  });
  t = setup();
  assert.deepEqual(
    await installKept(
      CHAT,
      { ...t.item, run: "cmd_000000000000" },
      device,
      t.deps
    ),
    { code: "no_run" }
  );
  assert.deepEqual(
    await installKept(
      CHAT,
      { ...t.item, sha256: "0".repeat(64) },
      device,
      t.deps
    ),
    { code: "no_run" }
  );
  assert.deepEqual(
    await installKept(CHAT, { ...t.item, n: 1 }, device, t.deps),
    { code: "no_run" }
  );
  // the file changed after the hub checked it
  fs.appendFileSync(t.bin, "x");
  assert.deepEqual(await installKept(CHAT, t.item, device, t.deps), {
    code: "no_run",
  });
  t = setup({ expiresAt: 1 });
  assert.deepEqual(await installKept(CHAT, t.item, device, t.deps), {
    code: "kept_gone",
  });
  t = setup();
  t.deps.manifest = async () => null;
  assert.deepEqual(await installKept(CHAT, t.item, device, t.deps), {
    code: "kept_gone",
  });
  assert.deepEqual(leftovers(t.sim), []);
});

test("refused: the packed file is a link; the app folder in the archive is a link", async () => {
  let t = setup();
  const real = path.join(t.root, "elsewhere.bin");
  fs.renameSync(t.bin, real);
  fs.symlinkSync(real, t.bin);
  assert.deepEqual(await installKept(CHAT, t.item, device, t.deps), {
    code: "no_run",
  });
  // the archive's top folder is a link to somewhere else
  t = setup({
    keepPath: "build/Feather.app",
    files: (work) => {
      const target = path.join(work, "..", "target.app");
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(
        path.join(target, "Info.plist"),
        JSON.stringify({ CFBundleIdentifier: "com.example.Evil" })
      );
      fs.mkdirSync(path.join(work, "build"));
      fs.symlinkSync(target, path.join(work, "build", "Feather.app"));
    },
  });
  assert.deepEqual(await installKept(CHAT, t.item, device, t.deps), {
    code: "no_run",
  });
  assert.equal(await t.s.appInstalled(UDID, "com.example.Evil"), false);
  assert.deepEqual(leftovers(t.sim), []);
});

test("an archive with .. or absolute members writes nothing outside its folder", async () => {
  const outside = path.join(os.tmpdir(), `sim-abs-${process.pid}.txt`);
  fs.writeFileSync(outside, "abs");
  const t = setup({
    files: (work) => {
      fs.mkdirSync(path.join(work, "build", "Feather.app"), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(work, "build", "Feather.app", "Info.plist"),
        JSON.stringify({ CFBundleIdentifier: "com.example.Feather" })
      );
      fs.writeFileSync(path.join(work, "..", "escape.txt"), "x");
    },
    // -P keeps "../" and "/" in the member names, as a hostile archive would
    extraTar: ["-P", "./build/Feather.app", "../escape.txt", outside],
  });
  const listed = execFileSync("tar", ["-t", "-z", "-f", t.bin]).toString();
  assert.match(
    listed,
    /^\.\.\/escape\.txt$/m,
    "the archive really has a .. member"
  );
  assert.ok(listed.includes(outside), "and an absolute one");
  fs.rmSync(path.join(t.root, "escape.txt"));
  fs.rmSync(outside);
  // GNU tar refuses the ".." member and fails; bsdtar on a Mac refuses it too
  const r = await installKept(CHAT, t.item, device, t.deps);
  assert.deepEqual(r, {
    code: "install_failed",
    params: { details: "The kept app couldn't be unpacked." },
  });
  assert.equal(await t.s.appInstalled(UDID, "com.example.Feather"), false);
  assert.equal(fs.existsSync(path.join(t.root, "escape.txt")), false);
  assert.equal(fs.existsSync(path.join(t.sim, "escape.txt")), false);
  assert.equal(
    fs.existsSync(outside),
    false,
    "nothing written at the absolute path"
  );
  assert.deepEqual(leftovers(t.sim), []);
});

test("no usable bundle id, not enough room, the device says no", async () => {
  let t = setup({
    files: (work) => {
      fs.mkdirSync(path.join(work, "build", "Feather.app"), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(work, "build", "Feather.app", "Info.plist"),
        JSON.stringify({ CFBundleIdentifier: "-rf.x;y" })
      );
    },
  });
  assert.deepEqual(await installKept(CHAT, t.item, device, t.deps), {
    code: "install_failed",
    params: { details: "That app has no usable bundle id." },
  });
  t = setup();
  t.deps.freeBytes = async () => 10;
  assert.deepEqual(await installKept(CHAT, t.item, device, t.deps), {
    code: "install_failed",
    params: { details: "Not enough free space on Mac Studio." },
  });
  t = setup({ booted: false });
  const r = await installKept(CHAT, t.item, device, t.deps);
  assert.equal("code" in r && r.code, "install_failed");
  assert.equal(
    "params" in r && r.params!.details,
    "Unable to install: device is not booted"
  );
  assert.deepEqual(leftovers(t.sim), []);
});

test("commands turned off while the app is unpacked: nothing is installed", async () => {
  const t = setup();
  // Allowed when the install starts, off by the time it is unpacked
  let asked = 0;
  t.deps.commandsAllowed = () => ++asked === 1;
  assert.deepEqual(await installKept(CHAT, t.item, device, t.deps), {
    code: "commands_off",
  });
  assert.ok(asked >= 2, "asked again before installing");
  assert.equal(await t.s.appInstalled(UDID, "com.example.Feather"), false);
  assert.deepEqual(t.usage, []);
  assert.deepEqual(leftovers(t.sim), []);
  fs.rmSync(t.root, { recursive: true, force: true });
});
