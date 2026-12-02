import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { buildRows } from "../../components/Chat/rows";
import {
  exportFileName,
  exportMarkdown,
  saveMethod,
} from "../../components/Chat/export-md";
import type { ChatItem } from "../../lib/claude-transcript";

const T0 = Date.parse("2026-12-02T09:14:00Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
let n = 0;
const user = (min: number, text: string): ChatItem => ({
  kind: "user",
  id: `u${++n}`,
  text,
  ts: at(min),
});
const says = (min: number, text: string): ChatItem => ({
  kind: "assistant",
  id: `a${++n}`,
  text,
  ts: at(min),
});
function tool(
  min: number,
  name: string,
  summary: string,
  result: Partial<Extract<ChatItem, { kind: "result" }>> = {}
): ChatItem[] {
  const id = `t${++n}`;
  return [
    { kind: "tool", id, name, summary, ts: at(min) },
    {
      kind: "result",
      id: `r${n}`,
      toolUseId: id,
      isError: false,
      preview: "",
      ...result,
    },
  ];
}

function md(
  items: ChatItem[],
  over: Partial<Parameters<typeof exportMarkdown>[0]> = {}
) {
  const { rows, results } = buildRows(items);
  return exportMarkdown({
    title: "Feather build",
    project: "feather-builder",
    machine: "Mac Studio",
    rows,
    results,
    now: T0 + 3 * 3_600_000,
    tz: "UTC",
    ...over,
  });
}

describe("export", () => {
  test("an empty chat: the header and a line", () => {
    const out = md([]);
    assert.ok(
      out.startsWith(
        "# Feather build\n\n- Project: feather-builder\n- Machine: Mac Studio\n"
      )
    );
    assert.ok(out.includes("- Exported from AgentOS: 2 Dec 2026, 12:14"));
    assert.ok(out.endsWith("No messages yet.\n"));
    assert.ok(!out.includes("Started"));
  });

  test("a short chat: turns, tool lines, code kept", () => {
    const out = md([
      user(0, "Fix the build"),
      says(1, "Looking.\n\n```swift\nlet x = 1\n```"),
      ...tool(2, "Edit", "/src/Foo.swift", { added: 38, removed: 9 }),
      ...tool(3, "Bash", "npm test", {
        isError: true,
        preview: "Exit code 1\n# pass 44\n# fail 2",
      }),
    ]);
    assert.ok(out.includes("- Started: 2 Dec 2026, 09:14"));
    assert.ok(out.includes("## You · 09:14\n\nFix the build"));
    assert.ok(
      out.includes("## Claude · 09:15\n\nLooking.\n\n```swift\nlet x = 1\n```")
    );
    // One Claude heading for the reply and its steps
    assert.equal(out.match(/## Claude/g)!.length, 1);
    assert.ok(out.includes("- Edited Foo.swift, +38 −9"), out);
    assert.ok(/- Tests failed.*2 of 46 tests failed/.test(out), out);
    assert.ok(!out.includes("# pass 44"), "no raw output by default");
  });

  test("raw output only when asked, fenced safely", () => {
    const items = [
      user(0, "go"),
      ...tool(1, "Bash", "ls", { preview: "a.txt\n```\nb.txt" }),
    ];
    const out = md(items, { includeRaw: true });
    assert.ok(
      out.includes("    ````text\n    a.txt\n    ```\n    b.txt\n    ````"),
      out
    );
  });

  test("the undo and attachment blocks are stripped; pictures named", () => {
    const text =
      '[AgentOS: the user undid turn 2; x]\n[AgentOS: attached session "b"]\nsummary\n[AgentOS: end of attached session "b"]\nLook at this /config/.agent-os/uploads/1730000000000-1a2b3c4d-IMG_7654.jpeg';
    const out = md([user(0, text)]);
    assert.ok(!out.includes("undid"));
    assert.ok(!out.includes("summary"));
    assert.ok(out.includes("Look at this"));
    assert.ok(out.includes("[Picture: IMG_7654]"), out);
  });

  test("a summary is quoted; a new day gets its own line", () => {
    const out = md([
      {
        kind: "summary",
        id: "s1",
        text: "Earlier: set up\nthe project",
        ts: at(0),
      },
      user(24 * 60, "next day"),
    ]);
    assert.ok(
      out.includes(
        "> Earlier conversation summarised\n>\n> Earlier: set up\n> the project"
      )
    );
    assert.ok(out.includes("### 3 Dec 2026"));
  });

  test("the note only when asked", () => {
    assert.ok(!md([user(0, "x")]).includes("My note"));
    assert.ok(
      md([user(0, "x")], { note: "check later" }).includes(
        "## My note\n\ncheck later"
      )
    );
  });

  test("a 500 turn chat, and the 5 MB cut", () => {
    const items: ChatItem[] = [];
    for (let i = 0; i < 500; i++) {
      items.push(user(i, `question ${i}`));
      items.push(says(i, "answer ".repeat(200)));
      items.push(...tool(i, "Read", `/f${i}.ts`));
    }
    const t = performance.now();
    const full = md(items);
    assert.ok(performance.now() - t < 500, `${performance.now() - t} ms`);
    assert.equal(full.match(/^## You/gm)!.length, 500);
    const cut = md(items, { maxBytes: 200_000 });
    assert.ok(new TextEncoder().encode(cut).length <= 200_000);
    assert.ok(
      /The first \d+ turns are left out to keep the file under 195 KB\./.test(
        cut
      ),
      cut.slice(0, 400)
    );
    assert.ok(cut.includes("question 499"));
    assert.ok(!cut.includes("question 0\n"));
  });

  test("failed steps read as failed", () => {
    const out = md([
      user(0, "build"),
      ...tool(1, "Bash", "npm run build", {
        isError: true,
        preview: "Exit code 1\nerror: No such module 'FeatherCore'",
      }),
    ]);
    assert.ok(
      out.includes("- Build failed, exit 1. No such module 'FeatherCore'"),
      out
    );
  });

  test("a code block left open in a message is closed at its end", () => {
    const out = md([
      user(0, "here is the log:\n```\nERROR boom"),
      says(1, "Fixed it."),
      user(2, "thanks"),
    ]);
    assert.equal((out.match(/^```/gm) ?? []).length % 2, 0, out);
    assert.match(out, /^## Claude · /m);
    assert.match(out, /^## You · 09:16$/m);
    const closed = md([says(1, "~~~~\ncode ``` inside")]);
    assert.match(closed, /code ``` inside\n~~~~\n/);
  });

  test("header fields are one line with no HTML", () => {
    const out = md([], {
      title: "t\n# injected <script>",
      project: "p <b>",
      machine: "m\nx",
    });
    assert.match(out, /^# t # injected &lt;script&gt;$/m);
    assert.match(out, /^- Project: p &lt;b&gt;$/m);
    assert.match(out, /^- Machine: m x$/m);
    assert.ok(!out.includes("<script>"));
  });

  test("the file name", () => {
    const d = new Date(2026, 11, 2);
    assert.equal(
      exportFileName("Fix the Café build!", d),
      "fix-the-cafe-build-chat-2026-12-02.md"
    );
    assert.equal(exportFileName("???", d), "agentos-chat-2026-12-02.md");
    assert.equal(exportFileName("Long chat", d), "long-chat-2026-12-02.md");
    assert.equal(exportFileName("Chatter", d), "chatter-chat-2026-12-02.md");
    assert.ok(exportFileName("x".repeat(100), d).length <= 60 + 19);
  });

  test("how the file reaches the owner", () => {
    const base = {
      native: false,
      mac: false,
      canShareFiles: false,
      touch: false,
    };
    assert.equal(saveMethod(base), "download");
    assert.equal(saveMethod({ ...base, mac: true }), "download");
    assert.equal(
      saveMethod({ ...base, touch: true, canShareFiles: true }),
      "share"
    );
    assert.equal(saveMethod({ ...base, touch: true }), "download");
    assert.equal(saveMethod({ ...base, native: true }), "copy");
    assert.equal(
      saveMethod({ ...base, native: true, canShareFiles: true }),
      "share"
    );
  });
});
