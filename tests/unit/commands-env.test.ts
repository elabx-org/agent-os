import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { commandEnv, commandPath, shellFor } from "../../lib/commands/env";

const SECRETS = {
  AGENT_OS_HOME: "/secret/home",
  AGENTOS_SHA: "abc",
  AGENTOS_E2E: "1",
  PORT: "3011",
  TMUX: "/tmp/tmux-1/default,1,0",
  TMUX_TMPDIR: "/tmp/x",
  TMUX_PANE: "%1",
  CLAUDE_CONFIG_DIR: "/c",
  CLAUDECODE: "1",
  ANTHROPIC_API_KEY: "sk-ant",
  OPENAI_API_KEY: "sk",
  GOOGLE_API_KEY: "g",
  GH_TOKEN: "ghp",
  GITHUB_TOKEN: "ghp",
  PASSWORD: "pw",
  SUDO_PASSWORD: "pw",
  NODE_OPTIONS: "--require /evil.js",
  LD_PRELOAD: "/evil.so",
  DYLD_INSERT_LIBRARIES: "/evil.dylib",
  SSH_AUTH_SOCK: "/tmp/ssh",
  AUTH_SECRET: "s",
  DB_PATH: "/db",
  RIG_SECRET: "planted",
};

test("commandEnv keeps only the allow-list and adds its own", () => {
  const env = commandEnv(
    "/cache/proj",
    {
      ...SECRETS,
      PATH: "/opt/bin:/usr/bin::relative/bin:.",
      HOME: "/Users/me",
      USER: "me",
      LANG: "en_GB.UTF-8",
      SHELL: "/bin/zsh",
      TZ: "Europe/London",
    },
    "linux"
  );
  for (const name of Object.keys(SECRETS)) {
    assert.equal(env[name], undefined, name);
  }
  assert.equal(env.HOME, "/Users/me");
  assert.equal(env.USER, "me");
  assert.equal(env.LANG, "en_GB.UTF-8");
  assert.equal(env.TZ, "Europe/London");
  assert.equal(env.TERM, "dumb");
  assert.equal(env.CI, "1");
  assert.equal(env.AGENTOS_CACHE, "/cache/proj");
  assert.equal(
    env.PATH,
    "/opt/bin:/usr/bin:/usr/local/bin:/bin:/usr/sbin:/sbin"
  );
  assert.deepEqual(Object.keys(env).sort(), [
    "AGENTOS_CACHE",
    "CI",
    "HOME",
    "LANG",
    "PATH",
    "SHELL",
    "TERM",
    "TZ",
    "USER",
  ]);
});

test("PATH gets Homebrew's folders on a Mac", () => {
  assert.equal(
    commandPath(undefined, "darwin"),
    "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/opt/homebrew/sbin"
  );
});

test("shellFor: the user's bash or zsh when listed, else the usual one", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-shells-"));
  const list = path.join(dir, "shells");
  fs.writeFileSync(list, "/bin/sh\n/bin/bash\n/usr/bin/zsh\n/tmp/evil/bash\n");
  assert.deepEqual(shellFor({ SHELL: "/bin/bash" }, "linux", list), {
    shell: "/bin/bash",
    args: ["-l", "-c"],
  });
  for (const SHELL of [
    "/tmp/evil/bash",
    "bash",
    "/usr/bin/fish",
    "/bin/sh",
    undefined,
  ]) {
    assert.equal(
      shellFor({ SHELL }, "linux", list).shell,
      "/bin/bash",
      String(SHELL)
    );
  }
  // Not listed at all
  fs.writeFileSync(list, "/bin/sh\n");
  assert.equal(
    shellFor({ SHELL: "/bin/bash" }, "linux", list).shell,
    "/bin/bash"
  );
  assert.equal(
    shellFor({ SHELL: "/bin/bash" }, "linux", path.join(dir, "none")).shell,
    "/bin/bash"
  );
  fs.rmSync(dir, { recursive: true, force: true });
});
