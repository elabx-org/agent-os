/**
 * The coordinator tools (scripts/agentos-mcp.mjs): registered with the
 * rule that only the owner answers permission requests, and against a
 * stand-in server they send the right bodies to /api/coordinator as an
 * agent, find the task by its number, and say plainly when the feature is
 * off.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const script = path.join(process.cwd(), "scripts", "agentos-mcp.mjs");
const source = fs.readFileSync(script, "utf8");

const TOOLS = ["plan_work", "list_plan", "add_task", "update_task"];
const ALL_TOOLS = [...TOOLS, "deliver"];

test("the four tools are registered, each with the owner's rule", () => {
  for (const name of TOOLS) {
    const at = source.indexOf(`"${name}",`);
    assert.ok(at > 0, name);
    const r = source.slice(at, source.indexOf("inputSchema", at));
    assert.match(r, /COORD_RULE/, name);
  }
  assert.match(
    source,
    /only the owner answers their permission requests and questions, in AgentOS\. You and the workers can't/
  );
});

const PLAN = {
  id: "plan_0123456789ab",
  sessionId: "s1",
  title: "Ship it",
  slots: 2,
  paused: false,
  state: "running",
  why: null,
  tasks: [
    {
      id: "task_000000000001",
      position: 0,
      title: "Fix toolbar",
      machine: null,
      dependsOn: [],
      state: "needs_you",
      worker: { sessionId: "w1", name: "Fix toolbar" },
      line: "Wants permission: xcodebuild test",
      result: null,
    },
    {
      id: "task_000000000002",
      position: 1,
      title: "Docs",
      machine: null,
      dependsOn: ["task_000000000001"],
      state: "queued",
      worker: null,
      line: null,
      result: null,
    },
  ],
};

test("against a stand-in server: bodies, the task by number, the off line", async () => {
  const seen: {
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
    body: any;
  }[] = [];
  let off = false;
  const server = http.createServer((req, res) => {
    let text = "";
    req.on("data", (c) => (text += c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      const url = req.url ?? "";
      if (!url.startsWith("/api/coordinator")) {
        res.writeHead(404).end("{}");
        return;
      }
      seen.push({
        method: req.method ?? "",
        url,
        headers: req.headers,
        body: text ? JSON.parse(text) : null,
      });
      if (off) {
        res.writeHead(404).end(JSON.stringify({ error: "not_found" }));
        return;
      }
      if (req.method === "POST" && url === "/api/coordinator/deliver")
        res.writeHead(201).end(
          JSON.stringify({
            item: {
              id: "dlv_000000000001",
              kind: "note",
              title: "Pose check",
              version: 2,
              taskId: "task_000000000001",
            },
          })
        );
      else if (req.method === "GET" && url === "/api/coordinator")
        res.end(JSON.stringify({ plans: [PLAN] }));
      else if (req.method === "POST" && url === "/api/coordinator")
        res.writeHead(201).end(JSON.stringify({ plan: PLAN, replaced: false }));
      else res.end(JSON.stringify({ plan: PLAN }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && k !== "TMUX" && k !== "TMUX_PANE") env[k] = v;
  env.AGENTOS_URL = `http://127.0.0.1:${port}`;
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [script], env })
  );
  type R = { content: { type: string; text?: string }[]; isError?: boolean };
  try {
    const listed = await client.listTools();
    for (const name of ALL_TOOLS)
      assert.ok(
        listed.tools.some((t) => t.name === name),
        name
      );

    let r = (await client.callTool({
      name: "plan_work",
      arguments: {
        title: "Ship it",
        tasks: [
          { title: "Fix toolbar" },
          { title: "Docs", text: "Write the notes", after: [1] },
        ],
      },
    })) as R;
    assert.equal(r.isError, undefined, r.content[0].text);
    const made = seen.at(-1)!;
    assert.equal(made.method, "POST");
    assert.equal(made.headers["x-agentos-origin"], "agent");
    assert.deepEqual(made.body, {
      title: "Ship it",
      tasks: [
        { title: "Fix toolbar", machine: null },
        { title: "Docs", text: "Write the notes", machine: null, after: [1] },
      ],
    });
    const out = JSON.parse(r.content[0].text!);
    assert.equal(out.tasks[0].state, "waiting for the owner");
    assert.match(out.tasks[0].note, /can only be answered by the user/);
    assert.deepEqual(out.tasks[1].after, [1]);

    r = (await client.callTool({
      name: "update_task",
      arguments: { task: 2, title: "Docs and README" },
    })) as R;
    assert.equal(r.isError, undefined, r.content[0].text);
    assert.equal(seen.at(-1)!.method, "PATCH");
    assert.equal(
      seen.at(-1)!.url,
      "/api/coordinator/plan_0123456789ab/tasks/task_000000000002"
    );
    assert.deepEqual(seen.at(-1)!.body, { title: "Docs and README" });

    r = (await client.callTool({
      name: "add_task",
      arguments: { tasks: [{ title: "Open the pull request", after: [1, 2] }] },
    })) as R;
    assert.equal(r.isError, undefined, r.content[0].text);
    assert.equal(seen.at(-1)!.url, "/api/coordinator/plan_0123456789ab/tasks");

    r = (await client.callTool({ name: "list_plan", arguments: {} })) as R;
    assert.equal(JSON.parse(r.content[0].text!).title, "Ship it");

    // deliver: a worker's note, as an agent, to the deliver route
    r = (await client.callTool({
      name: "deliver",
      arguments: { kind: "note", title: "Pose check", note: "All poses ok" },
    })) as R;
    assert.equal(r.isError, undefined, r.content[0].text);
    assert.equal(seen.at(-1)!.method, "POST");
    assert.equal(seen.at(-1)!.url, "/api/coordinator/deliver");
    assert.equal(seen.at(-1)!.headers["x-agentos-origin"], "agent");
    assert.deepEqual(seen.at(-1)!.body, {
      kind: "note",
      title: "Pose check",
      note: "All poses ok",
    });
    assert.equal(JSON.parse(r.content[0].text!).version, 2);
    // A file: its path in the worker's folder, as it was sent
    r = (await client.callTool({
      name: "deliver",
      arguments: { kind: "file", title: "App", path: "build/report.txt" },
    })) as R;
    assert.equal(seen.at(-1)!.url, "/api/coordinator/deliver");
    assert.deepEqual(seen.at(-1)!.body, {
      kind: "file",
      title: "App",
      path: "build/report.txt",
    });
    // A kind the tool doesn't offer goes nowhere
    const asked = seen.length;
    r = (await client.callTool({
      name: "deliver",
      arguments: { kind: "zip", title: "App" },
    })) as R;
    assert.equal(r.isError, true);
    assert.equal(seen.length, asked);

    off = true;
    r = (await client.callTool({ name: "list_plan", arguments: {} })) as R;
    assert.equal(r.isError, true);
    assert.match(r.content[0].text!, /Coordinator chats are off/);
  } finally {
    await client.close();
    server.close();
  }
});
