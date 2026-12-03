/**
 * The hub's guard before a simulator path goes down the link
 * (lib/sim/relay-guard.ts): off here is 404, a non-owner is 403, everything
 * else is untouched.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { isSimPath, simRelayRefusal } from "../../lib/sim/relay-guard";

test("which paths are the simulator's", () => {
  for (const p of [
    "/api/sim",
    "/api/sim/screenshot",
    "/api/sim?x=1",
    "/ws/sim?device=A",
  ])
    assert.equal(isSimPath(p), true, p);
  for (const p of [
    "/api/simple",
    "/api/sessions",
    "/ws/simulator",
    "/ws/terminal",
  ])
    assert.equal(isSimPath(p), false, p);
});

test("off is 404, then owner only, then through", () => {
  const on = () => true;
  const off = () => false;
  assert.equal(simRelayRefusal("/api/sessions", false, off), null);
  assert.equal(simRelayRefusal("/ws/sim?device=A", true, off)?.status, 404);
  assert.equal(simRelayRefusal("/ws/sim?device=A", false, on)?.status, 403);
  assert.deepEqual(JSON.parse(simRelayRefusal("/api/sim", false, on)!.body), {
    error: "user_only",
  });
  assert.equal(simRelayRefusal("/api/sim/screenshot", true, on), null);
});
