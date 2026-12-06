/**
 * The iOS app's copy of the two word lists and the change templates
 * (ios/App/ApprovalTables.swift) is generated from words.ts and actions.ts
 * by ios/scripts/approval-tables.ts: this fails when they drift apart. The
 * Mac app approves too, with its own copies of the tables and of the
 * canonical-bytes code (mac/Sources/Logic), written by the same script.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  MAC_CANONICAL_PATH,
  MAC_TABLES_PATH,
  SWIFT_CANONICAL_PATH,
  SWIFT_TABLES_PATH,
  swiftTables,
} from "../../ios/scripts/approval-tables";
import { ACTION_KINDS } from "../../lib/owner-approval/actions";
import { ADJECTIVES, NOUNS } from "../../lib/owner-approval/words";

test("ApprovalTables.swift is exactly what the script writes today", () => {
  const committed = fs.readFileSync(SWIFT_TABLES_PATH, "utf8");
  assert.equal(
    committed,
    swiftTables(),
    "Run `npx tsx ios/scripts/approval-tables.ts` and commit the result"
  );
});

test("the Mac app's ApprovalTables.swift is the same as the iPhone's", () => {
  assert.equal(
    fs.readFileSync(MAC_TABLES_PATH, "utf8"),
    swiftTables(),
    "Run `npx tsx ios/scripts/approval-tables.ts` and commit the result"
  );
});

test("the Mac app's ApprovalCanonical.swift is the iPhone's, byte for byte", () => {
  const ios = fs.readFileSync(SWIFT_CANONICAL_PATH);
  const mac = fs.readFileSync(MAC_CANONICAL_PATH);
  assert.ok(
    ios.equals(mac),
    "Run `npx tsx ios/scripts/approval-tables.ts` and commit the result"
  );
  // What the Mac signs is built by this code: the domain line and the
  // pinned vector's template are in it
  const text = ios.toString("utf8");
  assert.ok(text.includes('static let domain = "agentos-approval-v1\\n"'));
  assert.ok(text.includes("enum ApprovalText"));
});

test("the Swift lists hold every word in order, and every kind", () => {
  const swift = swiftTables();
  const words = (name: string) => {
    const block = swift.match(
      new RegExp(`static let ${name}: \\[String\\] = \\[([^\\]]*)\\]`)
    )?.[1];
    return [...(block ?? "").matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  };
  assert.deepEqual(words("adjectives"), [...ADJECTIVES]);
  assert.deepEqual(words("nouns"), [...NOUNS]);
  for (const kind of ACTION_KINDS)
    assert.ok(swift.includes(`"${kind}": "`), kind);
});
