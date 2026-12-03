import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  Inflight,
  memory,
  resetPulls,
  Semaphore,
  TtlCache,
  TTL,
} from "../../lib/pulls/cache";

describe("TtlCache", () => {
  test("expires with the clock", () => {
    let now = 1000;
    const c = new TtlCache<string>(5, () => now);
    c.set("a", "x", TTL.list);
    assert.equal(c.get("a"), "x");
    now += TTL.list - 1;
    assert.deepEqual(c.peek("a"), { value: "x", age: TTL.list - 1 });
    now += 1;
    assert.equal(c.get("a"), undefined);
  });
  test("Refresh only reads again past the gap (the age says)", () => {
    let now = 0;
    const c = new TtlCache<string>(5, () => now);
    c.set("list", "old", TTL.list);
    now = TTL.freshGap - 1;
    assert.ok(c.peek("list")!.age < TTL.freshGap, "too soon: keep the cache");
    now = TTL.freshGap;
    assert.ok(c.peek("list")!.age >= TTL.freshGap, "now Refresh may read");
  });
  test("keeps at most max, dropping the least recently used", () => {
    const c = new TtlCache<number>(2);
    c.set("a", 1, 1e9);
    c.set("b", 2, 1e9);
    c.get("a");
    c.set("c", 3, 1e9);
    assert.equal(c.get("b"), undefined);
    assert.equal(c.get("a"), 1);
    assert.equal(c.get("c"), 3);
    assert.equal(c.size, 2);
  });
});

describe("Inflight", () => {
  test("two asks at once share one call", async () => {
    const f = new Inflight();
    let calls = 0;
    const task = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return "v";
    };
    const [a, b] = await Promise.all([f.run("k", task), f.run("k", task)]);
    assert.equal(a, "v");
    assert.equal(b, "v");
    assert.equal(calls, 1);
    await f.run("k", task);
    assert.equal(calls, 2, "a later ask starts a new call");
  });
  test("a failure is shared and then forgotten", async () => {
    const f = new Inflight();
    await assert.rejects(
      f.run("k", async () => Promise.reject(new Error("x")))
    );
    assert.equal(await f.run("k", async () => 1), 1);
  });
});

describe("Semaphore", () => {
  test("at most 3 at a time", async () => {
    const s = new Semaphore(3);
    let active = 0;
    let most = 0;
    await Promise.all(
      Array.from({ length: 10 }, () =>
        s.run(async () => {
          active++;
          most = Math.max(most, active);
          await new Promise((r) => setTimeout(r, 5));
          active--;
        })
      )
    );
    assert.equal(most, 3);
    assert.equal(s.running, 0);
  });
  test("a task that throws frees its slot", async () => {
    const s = new Semaphore(1);
    await assert.rejects(s.run(async () => Promise.reject(new Error("x"))));
    assert.equal(await s.run(async () => 2), 2);
  });
});

describe("resetPulls", () => {
  test("forgets everything", () => {
    const m = memory();
    m.views.set("x", 1, 1e9);
    m.counts = { needYou: 1, review: 1, failing: 0, at: 1 };
    resetPulls();
    assert.equal(memory().views.get("x"), undefined);
    assert.equal(memory().counts, null);
    assert.notEqual(memory(), m);
  });
});
