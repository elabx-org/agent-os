/**
 * `agent-os link ...` on a machine being linked to a hub: the parts that
 * need the app's own code (the invite, the key, the sign-in, the state).
 * scripts/agentos-machine.sh runs this with tsx and does the rest.
 *
 *   setup <invite>   save the hub's address, make this machine's key, sign in
 *   signin           sign in again (the stored sign-in ran out)
 *   wait             show where the link stands until it's approved
 *   status           one line: where the link stands
 *   forget           remove the key, the sign-in, the hub's pinned identity
 *                    and the link settings
 *   update-check     whether an update may go on (agentos-machine.sh update)
 *   update-missing   that commit isn't in the repository (agentos-machine.sh update)
 */

import { execFileSync, spawn } from "child_process";
import fs from "fs";
import os from "os";
import { decodeInvite } from "../lib/link/hub-config";
import { clearHubPin, hubPinPath, writeHubPin } from "../lib/link/hub-pin";
import { describeLink, waitStep } from "../lib/link/link-status";
import { matchCode } from "../lib/link/keys";
import {
  keyAccount,
  linkConfigPath,
  linkStatePath,
  loadOrCreateKey,
  readLinkConfig,
  writeLinkConfig,
  type LinkStatusFile,
} from "../lib/link/machine";
import { deleteSecret } from "../lib/link/secrets";
import { forgetSignIn, interactiveSignIn } from "../lib/link/signin";
import {
  clearRefusedUpdate,
  decideUpdate,
  heldBackFrom,
  parseCommit,
  UPDATE_REFUSALS,
  updateFacts,
  writeRefusedUpdate,
} from "../lib/link/update-rules";

const say = (text: string): void => {
  process.stdout.write(text + "\n");
};
const fail = (text: string): never => {
  process.stderr.write(text + "\n");
  process.exit(1);
};

function machineName(): string {
  if (process.env.AGENTOS_MACHINE_NAME) return process.env.AGENTOS_MACHINE_NAME;
  if (process.platform === "darwin") {
    try {
      return execFileSync("/usr/sbin/scutil", ["--get", "ComputerName"], {
        encoding: "utf8",
      }).trim();
    } catch {
      // fall through
    }
  }
  return os.hostname().replace(/\.local$/, "");
}

function openInBrowser(url: string): void {
  say("");
  say("Opening your browser to sign in. If it doesn't open, go to:");
  say(`  ${url}`);
  say("");
  if (process.platform === "darwin") {
    spawn("/usr/bin/open", [url], { stdio: "ignore", detached: true }).unref();
  }
}

async function signIn(): Promise<void> {
  const config = readLinkConfig();
  if (!config) return fail("This machine isn't set up to link yet.");
  if (!config.signIn) return say("No sign-in is needed for this AgentOS.");
  await interactiveSignIn(config.hubUrl, config.signIn, openInBrowser);
  say("Signed in.");
}

async function setup(invite: string | undefined): Promise<void> {
  const decoded = invite ? decodeInvite(invite) : null;
  if (!decoded) {
    return fail(
      "That command is incomplete or out of date. Copy a fresh one from AgentOS: Settings, Machines, Add a Mac."
    );
  }
  // Linking is how the owner says which hub to trust: it replaces any pin.
  // First, so a pin that can't be saved leaves the old link as it was
  if (decoded.hubKey) writeHubPin(decoded.hubUrl, decoded.hubKey, "invite");
  else clearHubPin();
  writeLinkConfig({
    hubUrl: decoded.hubUrl,
    name: machineName(),
    code: decoded.code,
    signIn: decoded.signIn,
  });
  const key = loadOrCreateKey(decoded.hubUrl);
  say(`Linking "${machineName()}" to ${new URL(decoded.hubUrl).host}`);
  say(`This machine's code: ${matchCode(key.publicKey)}`);
  say(
    decoded.hubKey
      ? "This machine knows that AgentOS's identity (it came with the command) and refuses any other."
      : "This machine will remember that AgentOS's identity the first time it connects, and refuse any other."
  );
  await signIn();
}

function readState(): LinkStatusFile | null {
  try {
    return JSON.parse(
      fs.readFileSync(linkStatePath(), "utf8")
    ) as LinkStatusFile;
  } catch {
    return null;
  }
}

async function wait(): Promise<void> {
  const since = Date.now();
  const until = since + 15 * 60_000;
  let last = "";
  while (Date.now() < until) {
    const { line, done } = waitStep(readState(), since, heldBackFrom());
    if (line !== last) {
      say(line);
      last = line;
    }
    if (done === "linked") return;
    if (done === "failed") process.exit(2);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  fail(
    "Still waiting. This machine keeps trying; approve it in AgentOS when you're ready."
  );
}

function forget(): void {
  const config = readLinkConfig();
  if (config) {
    deleteSecret(keyAccount(config.hubUrl));
    forgetSignIn(config.hubUrl);
  }
  for (const file of [linkConfigPath(), linkStatePath(), hubPinPath()]) {
    fs.rmSync(file, { force: true });
  }
  say(
    "This machine's key, sign-in, the hub's identity and link settings are removed."
  );
}

/**
 * update-check <commit> <clone> [--allow-older]: whether the update may go
 * on (scripts/agentos-machine.sh). Runs with this copy's code, never the
 * target's. Exit 0: go on, 3: already on it, 1: refused (said why).
 */
function updateCheck(args: string[]): void {
  const [target, cloneDir, ...rest] = args;
  const allowOlder = rest.length === 1 && rest[0] === "--allow-older";
  if (!cloneDir || (rest.length > 0 && !allowOlder)) {
    return fail(
      "Usage: agent-os link update-check <commit> <clone> [--allow-older]"
    );
  }
  const facts = updateFacts(process.cwd(), cloneDir, target, allowOlder);
  const decision = decideUpdate(facts);
  if (decision.action === "same") {
    clearRefusedUpdate();
    say("Already on that version.");
    process.exit(3);
  }
  if (decision.action === "refuse") {
    // Not fetched again: an older one until another update goes through,
    // a missing one for a while (lib/link/update-rules.ts)
    if (decision.code === "older" || decision.code === "not_in_repo") {
      writeRefusedUpdate(target, decision.code);
    }
    return fail(`Not updating: ${UPDATE_REFUSALS[decision.code]}`);
  }
  clearRefusedUpdate();
  if (decision.why === "owner_allowed") {
    say("Going back to an older version, as asked on this machine.");
  }
}

/** update-missing <commit>: the clone has no such commit; not tried again for a while */
function updateMissing(sha: string | undefined): void {
  if (!sha || !parseCommit(sha)) {
    return fail("Usage: agent-os link update-missing <commit>");
  }
  writeRefusedUpdate(sha, "not_in_repo");
}

const [command, argument] = process.argv.slice(2);
const run: Record<string, () => Promise<void> | void> = {
  setup: () => setup(argument),
  signin: signIn,
  wait,
  status: () => say(describeLink(readState(), heldBackFrom())),
  forget,
  "update-check": () => updateCheck(process.argv.slice(3)),
  "update-missing": () => updateMissing(argument),
};
Promise.resolve(
  (run[command] ?? (() => fail(`Unknown command: ${command ?? ""}`)))()
).catch((error: Error) => fail(`Didn't work: ${error.message}`));
