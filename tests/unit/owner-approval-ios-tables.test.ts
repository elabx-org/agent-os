/**
 * The iOS app's copy of the two word lists and the change templates
 * (ios/App/ApprovalTables.swift) is generated from words.ts and actions.ts
 * by ios/scripts/approval-tables.ts: this fails when they drift apart.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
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
