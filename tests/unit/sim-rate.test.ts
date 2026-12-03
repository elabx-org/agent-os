// How fast a viewer may talk to the simulator (lib/sim/rate.ts), on the Mac
// and on the hub before it relays over the link.
import test from "node:test";
import assert from "node:assert/strict";
import {
  RELAY_RATE,
  Rate,
  VIEWER_RATE,
  isSimSocketPath,
} from "../../lib/sim/rate";

test("a flood over two seconds closes it; 200 a second is fine", () => {
  const r = new Rate(0);
  const seen = new Set<string>();
  for (let t = 0; t < 3000; t += 0.5) seen.add(r.take(t));
  assert.ok(seen.has("flood"));
  const calm = new Rate(0);
  const kinds = new Set<string>();
  for (let t = 0; t < 5000; t += 5) kinds.add(calm.take(t));
  assert.deepEqual([...kinds], ["ok"]);
});

test("100,000 messages in 0.6 s: closed within the first few thousand, and past the burst nothing goes through", () => {
  for (const limits of [VIEWER_RATE, RELAY_RATE]) {
    const r = new Rate(0, limits);
    let ok = 0;
    let at = -1;
    for (let i = 0; i < 100_000; i++) {
      const k = r.take((i * 600) / 100_000);
      if (k === "ok") ok++;
      if (k === "flood") {
        at = i;
        break;
      }
    }
    assert.ok(at > 0 && at <= limits.flood * 2 + 1, `closed at ${at}`);
    assert.ok(ok <= limits.burst + 10, `${ok} went through`);
  }
});

test("an honest page's busiest second passes the hub untouched", () => {
  // 120 moves and 120 acks a second, for 10 s
  const r = new Rate(0, RELAY_RATE);
  for (let t = 0; t < 10_000; t += 1000 / 240) assert.equal(r.take(t), "ok");
});

test("only the simulator's socket is limited at the hub", () => {
  assert.equal(isSimSocketPath("/ws/sim?device=A"), true);
  assert.equal(isSimSocketPath("/ws/sim"), true);
  assert.equal(isSimSocketPath("/ws/simx"), false);
  assert.equal(isSimSocketPath("/ws/terminal?x=1"), false);
});
