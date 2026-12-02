import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { scriptFromTranscript } from "../../lib/claude-workflows";

const SCRIPT = `export const meta = {
  name: 'build-it',
  phases: [{ title: 'Design' }, { title: "Build" }],
}
`;

function session() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wf-script-"));
  const transcript = path.join(dir, "abc.jsonl");
  const scripts = path.join(dir, "abc", "workflows", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  return { dir, transcript, scripts };
}

test("a running workflow is named from the script beside the session", () => {
  const s = session();
  try {
    // A transcript too large to hold as one string must never be read whole:
    // here it doesn't exist at all, and the name still comes back
    fs.writeFileSync(path.join(s.scripts, "build-it-wf_aa11-22b.js"), SCRIPT);
    assert.deepEqual(scriptFromTranscript(s.transcript, "wf_aa11-22b"), {
      name: "build-it",
      phases: ["Design", "Build"],
    });
    assert.equal(scriptFromTranscript(s.transcript, "wf_other-000"), null);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a run that carried on from another is named from the transcript's end", () => {
  const s = session();
  try {
    const file = path.join(s.scripts, "build-it-wf_first-001.js");
    fs.writeFileSync(file, SCRIPT);
    const line = (text: string) =>
      JSON.stringify({ type: "user", message: { content: text } }) + "\n";
    fs.writeFileSync(
      s.transcript,
      line("x".repeat(5000)) +
        line(
          `Transcript dir: /t/wf_later-002\nScript file: ${file}\nRun ID: wf_later-002`
        )
    );
    assert.deepEqual(scriptFromTranscript(s.transcript, "wf_later-002"), {
      name: "build-it",
      phases: ["Design", "Build"],
    });
    assert.equal(scriptFromTranscript(s.transcript, "wf_never-003"), null);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});
