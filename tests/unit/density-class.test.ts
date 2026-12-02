import { test } from "node:test";
import assert from "node:assert/strict";
import { deskShell, densityFor } from "../../lib/density-class";

test("densityFor: desk only for a fine pointer on the desktop layout", () => {
  // Desktop browser and the Mac app (fine pointer, no agentosNative)
  assert.equal(
    densityFor({ mode: "desktop", native: false, coarse: false }),
    "desk"
  );
  // An iPad browser: the desktop layout, but a finger
  assert.equal(
    densityFor({ mode: "desktop", native: false, coarse: true }),
    "touch"
  );
  // The iOS app is always touch, even wide
  assert.equal(
    densityFor({ mode: "desktop", native: true, coarse: false }),
    "touch"
  );
  for (const mode of [
    "phone",
    "duo-closed",
    "duo-open",
    "tabletop",
    "book",
  ] as const) {
    assert.equal(densityFor({ mode, native: false, coarse: false }), "touch");
    assert.equal(densityFor({ mode, native: true, coarse: true }), "touch");
  }
});

test("deskShell: the new sidebar only with New look, on the desktop layout, outside the iOS app", () => {
  assert.equal(
    deskShell({ newLook: true, mode: "desktop", native: false }),
    true
  );
  assert.equal(
    deskShell({ newLook: false, mode: "desktop", native: false }),
    false
  );
  assert.equal(
    deskShell({ newLook: true, mode: "desktop", native: true }),
    false
  );
  assert.equal(
    deskShell({ newLook: true, mode: "duo-open", native: false }),
    false
  );
});
