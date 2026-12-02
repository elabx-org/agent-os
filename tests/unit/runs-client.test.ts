/**
 * The typed client calls the run page uses (data/commands.ts keptDownload
 * and removeKept, data/runs.ts setRunNotify): always to the hub, refusals
 * in words, and a download only ever of our own route.
 */

import test, { before } from "node:test";
import assert from "node:assert/strict";

interface Call {
  url: string;
  method: string;
  machine: string | null;
  body: string | null;
}
const calls: Call[] = [];
let answer: (c: Call) => Response = () => new Response("{}");
const clicked: { href: string; download: string }[] = [];

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const c: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      machine: headers.get("x-agentos-machine"),
      body: (init?.body as string) ?? null,
    };
    calls.push(c);
    return answer(c);
  }) as typeof fetch;
  (globalThis as unknown as { document: unknown }).document = {
    cookie: "",
    body: { appendChild: () => {} },
    createElement: () => {
      const a = {
        href: "",
        download: "",
        rel: "",
        style: {} as Record<string, string>,
        click() {
          clicked.push({ href: a.href, download: a.download });
        },
        remove() {},
      };
      return a;
    },
  };
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

test("a download: a ticket from the hub, then the browser takes the file", async () => {
  const { keptDownload, CommandError } = await import("../../data/commands");
  answer = () =>
    json({
      url: "/api/commands/cmd_0123456789ab/kept/0?t=abc&machine=hub",
      name: "App.app.tar.gz",
      size: 10,
    });
  const got = await keptDownload("cmd_0123456789ab", 0);
  assert.deepEqual(got, { name: "App.app.tar.gz", size: 10 });
  const c = calls.at(-1)!;
  assert.equal(c.url, "/api/commands/cmd_0123456789ab/kept/0");
  assert.equal(c.method, "POST");
  assert.equal(c.machine, "hub");
  assert.deepEqual(clicked.at(-1), {
    href: "/api/commands/cmd_0123456789ab/kept/0?t=abc&machine=hub",
    download: "App.app.tar.gz",
  });
  // A refusal in its words, and nothing downloaded
  const before = clicked.length;
  answer = () =>
    json(
      { error: "Mac Studio is offline. You can download it when it is back." },
      409
    );
  await assert.rejects(keptDownload("cmd_0123456789ab", 0), (e: unknown) => {
    assert.ok(e instanceof CommandError);
    assert.equal(e.status, 409);
    assert.match(e.message, /Mac Studio is offline/);
    return true;
  });
  // Anything but our own route is never opened
  answer = () => json({ url: "https://evil.example/x", name: "x", size: 1 });
  await assert.rejects(keptDownload("cmd_0123456789ab", 0));
  assert.equal(clicked.length, before);
});

test("removing kept files, and the notification switches", async () => {
  const { removeKept } = await import("../../data/commands");
  answer = () => json({ kept: { state: "removed", items: [] } });
  assert.equal((await removeKept("cmd_0123456789ab")).state, "removed");
  assert.equal(calls.at(-1)!.method, "DELETE");
  assert.equal(calls.at(-1)!.url, "/api/commands/cmd_0123456789ab/kept");
  const { setRunNotify } = await import("../../data/runs");
  answer = () => json({ failed: true, long: true, longMinutes: 5 });
  assert.deepEqual(await setRunNotify({ long: true }), {
    failed: true,
    long: true,
    longMinutes: 5,
  });
  const c = calls.at(-1)!;
  assert.equal(c.url, "/api/runs/notify");
  assert.equal(c.method, "PUT");
  assert.equal(c.machine, "hub");
  assert.equal(c.body, '{"long":true}');
});
